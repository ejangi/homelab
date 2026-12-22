use std::{
    net::IpAddr,
    path::Path,
    time::{Duration, SystemTime},
};

use axum::{
    extract::{Query, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use chrono::Utc;
use fast_image_resize::{images::Image, Resizer};
use image::{DynamicImage, GenericImageView, ImageFormat, Rgba, RgbaImage};
use regex::Regex;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use tracing::{info, warn};
use url::Url;
use uuid::Uuid;

use crate::{models::LogoCandidate, state::AppState};

const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct ProcessedImage {
    pub source_url: String,
    pub local_path: String,
    pub width: i32,
    pub height: i32,
    pub aspect_ratio: f32,
    pub phash: i64,
    pub hero_image_eligible: bool,
}

fn image_blocklist() -> Regex {
    Regex::new(r"(?i)(?:1x1\.(?:gif|png)|tracking[-_]?pixel|spacer\.(?:gif|png)|avatar|gravatar\.com|favicon|emoji|feedburner|\.svg$|\.gif$)")
        .expect("valid blocklist regex")
}

/// 64-bit difference hash (dHash) over a 9x8 grayscale thumbnail.
pub fn compute_dhash(img: &DynamicImage) -> i64 {
    let small = img
        .resize_exact(9, 8, image::imageops::FilterType::Triangle)
        .to_luma8();
    let mut hash: u64 = 0;
    for y in 0..8 {
        for x in 0..8 {
            let left = small.get_pixel(x, y)[0];
            let right = small.get_pixel(x + 1, y)[0];
            if left > right {
                hash |= 1u64 << (y * 8 + x);
            }
        }
    }
    hash as i64
}

fn resize_image(img: &DynamicImage, max_width: u32) -> anyhow::Result<DynamicImage> {
    let (w, h) = img.dimensions();
    if w <= max_width || w == 0 || h == 0 {
        return Ok(img.clone());
    }
    let new_w = max_width;
    let new_h = ((h as f64) * (new_w as f64 / w as f64)).round().max(1.0) as u32;

    let rgba = img.to_rgba8();
    let src_image = Image::from_vec_u8(w, h, rgba.into_raw(), fast_image_resize::PixelType::U8x4)?;
    let mut dst_image = Image::new(new_w, new_h, fast_image_resize::PixelType::U8x4);
    let mut resizer = Resizer::new();
    resizer.resize(&src_image, &mut dst_image, None)?;
    let out_rgba = RgbaImage::from_raw(new_w, new_h, dst_image.into_vec())
        .ok_or_else(|| anyhow::anyhow!("Failed to rebuild resized RGBA buffer"))?;
    Ok(DynamicImage::ImageRgba8(out_rgba))
}

fn encode_webp(img: &DynamicImage) -> anyhow::Result<Vec<u8>> {
    let mut cursor = std::io::Cursor::new(Vec::new());
    img.write_to(&mut cursor, ImageFormat::WebP)?;
    Ok(cursor.into_inner())
}

pub async fn process_feature_image_candidates(
    http: &reqwest::Client,
    pool: &PgPool,
    media_dir: &Path,
    feed_id: Uuid,
    article_id: Uuid,
    canonical_url: &str,
    candidates: &[String],
) -> Option<ProcessedImage> {
    let blocklist = image_blocklist();
    let base = Url::parse(canonical_url).ok();

    for raw in candidates {
        let resolved = match (&base, Url::parse(raw)) {
            (_, Ok(u)) => u.to_string(),
            (Some(b), Err(_)) => match b.join(raw) {
                Ok(u) => u.to_string(),
                Err(_) => continue,
            },
            (None, Err(_)) => continue,
        };

        if !resolved.starts_with("http://") && !resolved.starts_with("https://") {
            continue;
        }
        if blocklist.is_match(&resolved) {
            continue;
        }

        let resp = match http.get(&resolved).send().await {
            Ok(r) if r.status().is_success() => r,
            _ => continue,
        };
        if let Some(len) = resp.content_length() {
            if len as usize > MAX_IMAGE_BYTES {
                continue;
            }
        }
        let bytes = match resp.bytes().await {
            Ok(b) if !b.is_empty() && b.len() <= MAX_IMAGE_BYTES => b,
            _ => continue,
        };

        let dims = match imagesize::blob_size(&bytes) {
            Ok(d) if d.width > 0 && d.height > 0 => d,
            _ => continue,
        };
        let width = dims.width as i32;
        let height = dims.height as i32;
        let aspect = (width as f32) / (height as f32);

        // Dimension routing gate (Section 6.2)
        if width < 300 || !(0.65..=2.5).contains(&aspect) {
            continue;
        }

        let hero_eligible = width >= 1000 && (1.4..=2.2).contains(&aspect);
        let grid_eligible = width >= 400 && (0.7..=2.4).contains(&aspect);
        if !hero_eligible && !grid_eligible {
            continue;
        }

        // Offload CPU-heavy image decode, dHash, resize, and WebP encoding to blocking thread pool
        // so background article ingestion never stalls Tokio HTTP worker threads.
        let bytes_vec = bytes.to_vec();
        let max_w = if hero_eligible { 1400u32 } else { 800u32 };
        let (phash, webp_bytes) = match tokio::task::spawn_blocking(move || -> anyhow::Result<(i64, Vec<u8>)> {
            let decoded = image::load_from_memory(&bytes_vec)?;
            let phash = compute_dhash(&decoded);
            let resized = resize_image(&decoded, max_w)?;
            let webp = encode_webp(&resized)?;
            Ok((phash, webp))
        })
        .await
        {
            Ok(Ok(pair)) => pair,
            _ => continue,
        };

        // Upsert into broadsheet_feed_image_hashes; discard sitewide default OG images (>= 3)
        let occ: i32 = match sqlx::query(
            r#"
            INSERT INTO broadsheet_feed_image_hashes (feed_id, image_phash, occurrence_count, last_seen_at)
            VALUES ($1, $2, 1, now())
            ON CONFLICT (feed_id, image_phash)
            DO UPDATE SET occurrence_count = broadsheet_feed_image_hashes.occurrence_count + 1,
                          last_seen_at = now()
            RETURNING occurrence_count
            "#,
        )
        .bind(feed_id)
        .bind(phash)
        .fetch_one(pool)
        .await
        {
            Ok(row) => row.get("occurrence_count"),
            Err(_) => 1,
        };

        if occ >= 3 {
            continue;
        }

        let ym = Utc::now().format("%Y-%m").to_string();
        let rel_path = format!("thumbnails/{}/{}.webp", ym, article_id);
        let full_path = media_dir.join(&rel_path);
        if let Some(parent) = full_path.parent() {
            let _ = tokio::fs::create_dir_all(parent).await;
        }
        if tokio::fs::write(&full_path, &webp_bytes).await.is_err() {
            continue;
        }

        return Some(ProcessedImage {
            source_url: resolved,
            local_path: rel_path,
            width,
            height,
            aspect_ratio: aspect,
            phash,
            hero_image_eligible: hero_eligible,
        });
    }

    None
}

pub fn is_multicolor_svg(raw_svg: &str) -> bool {
    let re = Regex::new(r#"(?i)fill\s*[:=]\s*['"]?(#[0-9a-f]{3,8}|rgb\([^)]+\)|[a-z]+)"#)
        .expect("valid fill color regex");
    let mut fg_colors = std::collections::HashSet::new();
    for cap in re.captures_iter(raw_svg) {
        let c = cap[1].trim().to_lowercase();
        if matches!(
            c.as_str(),
            "none" | "transparent" | "currentcolor" | "inherit" | "#fff" | "#ffffff" | "white"
        ) {
            continue;
        }
        fg_colors.insert(c);
        if fg_colors.len() >= 2 {
            return true;
        }
    }
    false
}

/// Sanitize and normalize an inline SVG logo to monochrome `#ffffff` and strip scripts/background rects.
pub fn normalize_svg_markup(raw_svg: &str) -> anyhow::Result<String> {
    normalize_svg_markup_with_mode(raw_svg, true)
}

pub fn normalize_svg_markup_with_mode(
    raw_svg: &str,
    force_monochrome: bool,
) -> anyhow::Result<String> {
    let doc = roxmltree::Document::parse(raw_svg)
        .map_err(|e| anyhow::anyhow!("Invalid SVG XML: {}", e))?;
    let root = doc.root_element();
    if root.tag_name().name().to_lowercase() != "svg" {
        return Err(anyhow::anyhow!("Root element is not <svg>"));
    }

    let viewbox_dims: Option<(f64, f64)> = root.attribute("viewBox").and_then(|vb| {
        let parts: Vec<f64> = vb
            .split(|c: char| c.is_whitespace() || c == ',')
            .filter(|s| !s.is_empty())
            .filter_map(|s| s.parse::<f64>().ok())
            .collect();
        if parts.len() == 4 && parts[2] > 0.0 && parts[3] > 0.0 {
            Some((parts[2], parts[3]))
        } else {
            None
        }
    });

    fn escape_xml_attr(s: &str) -> String {
        s.replace('&', "&amp;")
            .replace('"', "&quot;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    }

    fn write_node(
        node: roxmltree::Node,
        out: &mut String,
        viewbox_dims: Option<(f64, f64)>,
        force_monochrome: bool,
    ) {
        if node.is_text() {
            if let Some(t) = node.text() {
                out.push_str(&escape_xml_attr(t));
            }
            return;
        }
        if !node.is_element() {
            return;
        }
        let tag = node.tag_name().name();
        let tag_lower = tag.to_lowercase();
        if tag_lower == "script" || tag_lower == "foreignobject" {
            return;
        }

        // Remove full-bleed background <rect> matching viewBox
        if tag_lower == "rect" {
            if let Some((vw, vh)) = viewbox_dims {
                let rw = node
                    .attribute("width")
                    .and_then(|s| s.trim_end_matches("px").parse::<f64>().ok());
                let rh = node
                    .attribute("height")
                    .and_then(|s| s.trim_end_matches("px").parse::<f64>().ok());
                let is_pct_full =
                    node.attribute("width") == Some("100%") && node.attribute("height") == Some("100%");
                let is_vb_full = matches!((rw, rh), (Some(w), Some(h)) if (w - vw).abs() < 2.0 && (h - vh).abs() < 2.0);
                if is_pct_full || is_vb_full {
                    return;
                }
            }
        }

        out.push('<');
        out.push_str(tag);

        let mut has_fill = false;
        let mut has_xmlns = false;
        for attr in node.attributes() {
            let name = attr.name();
            let name_lower = name.to_lowercase();
            if name_lower.starts_with("on") {
                continue;
            }
            if name_lower == "xmlns" {
                has_xmlns = true;
            }
            let val = if force_monochrome && name_lower == "fill" {
                has_fill = true;
                if attr.value().eq_ignore_ascii_case("none") {
                    "none".to_string()
                } else {
                    "#ffffff".to_string()
                }
            } else if force_monochrome && name_lower == "stroke" {
                if attr.value().eq_ignore_ascii_case("none") {
                    "none".to_string()
                } else {
                    "#ffffff".to_string()
                }
            } else if force_monochrome && name_lower == "style" {
                // Rewrite fill/stroke inside inline style
                let fill_re = Regex::new(r"(?i)fill\s*:\s*(?!none\b)[^;]+").unwrap();
                let stroke_re = Regex::new(r"(?i)stroke\s*:\s*(?!none\b)[^;]+").unwrap();
                let s1 = fill_re.replace_all(attr.value(), "fill:#ffffff");
                stroke_re.replace_all(&s1, "stroke:#ffffff").to_string()
            } else {
                attr.value().to_string()
            };

            let out_name = match name_lower.as_str() {
                "viewbox" => "viewBox",
                "preserveaspectratio" => "preserveAspectRatio",
                _ => name,
            };

            out.push(' ');
            out.push_str(out_name);
            out.push_str("=\"");
            out.push_str(&escape_xml_attr(&val));
            out.push('"');
        }

        if tag_lower == "svg" {
            if !has_xmlns {
                out.push_str(" xmlns=\"http://www.w3.org/2000/svg\"");
            }
            if force_monochrome && !has_fill {
                out.push_str(" fill=\"#ffffff\"");
            }
        }

        if !node.has_children() {
            out.push_str("/>");
            return;
        }
        out.push('>');
        for child in node.children() {
            write_node(child, out, viewbox_dims, force_monochrome);
        }
        out.push_str("</");
        out.push_str(tag);
        out.push('>');
    }

    let mut out = String::new();
    write_node(root, &mut out, viewbox_dims, force_monochrome);
    Ok(out)
}

pub async fn normalize_and_save_logo(
    http: &reqwest::Client,
    media_dir: &Path,
    feed_id: Uuid,
    candidate: &LogoCandidate,
) -> (Option<String>, String) {
    let logos_dir = media_dir.join("logos");
    let _ = tokio::fs::create_dir_all(&logos_dir).await;

    if candidate.kind == "inline_svg" {
        if let Some(svg) = &candidate.svg_markup {
            let multicolor = is_multicolor_svg(svg);
            if let Ok(clean) = normalize_svg_markup_with_mode(svg, !multicolor) {
                let rel = format!("logos/{}.svg", feed_id);
                if tokio::fs::write(media_dir.join(&rel), clean.as_bytes())
                    .await
                    .is_ok()
                {
                    let fmt = if multicolor { "svg_color" } else { "svg_current_color" };
                    return (Some(rel), fmt.to_string());
                }
            }
        }
    }

    if let Some(url) = &candidate.image_url {
        if let Ok(resp) = http.get(url).send().await {
            if resp.status().is_success() {
                let content_type = resp
                    .headers()
                    .get(reqwest::header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .to_lowercase();
                if let Ok(bytes) = resp.bytes().await {
                    if content_type.contains("svg") || url.to_lowercase().ends_with(".svg") {
                        if let Ok(svg_str) = std::str::from_utf8(&bytes) {
                            let multicolor = is_multicolor_svg(svg_str);
                            if let Ok(clean) = normalize_svg_markup_with_mode(svg_str, !multicolor) {
                                let rel = format!("logos/{}.svg", feed_id);
                                if tokio::fs::write(media_dir.join(&rel), clean.as_bytes())
                                    .await
                                    .is_ok()
                                {
                                    let fmt = if multicolor { "svg_color" } else { "svg_current_color" };
                                    return (Some(rel), fmt.to_string());
                                }
                            }
                        }
                    } else if let Ok(img) = image::load_from_memory(&bytes) {
                        let (w, h) = img.dimensions();
                        let aspect = if h > 0 { w as f32 / h as f32 } else { 0.0 };
                        if aspect < 1.3 {
                            return (None, "wordmark_only".to_string());
                        }
                        let rgba = img.to_rgba8();
                        let has_transparency = rgba.pixels().any(|p| p[3] < 245);
                        if !has_transparency {
                            return (None, "wordmark_only".to_string());
                        }

                        // Convert to white-on-transparent and trim transparent padding
                        let mut min_x = w;
                        let mut min_y = h;
                        let mut max_x = 0u32;
                        let mut max_y = 0u32;
                        for (x, y, p) in rgba.enumerate_pixels() {
                            if p[3] > 8 {
                                min_x = min_x.min(x);
                                min_y = min_y.min(y);
                                max_x = max_x.max(x);
                                max_y = max_y.max(y);
                            }
                        }
                        if max_x >= min_x && max_y >= min_y {
                            let tw = max_x - min_x + 1;
                            let th = max_y - min_y + 1;
                            let mut out = RgbaImage::new(tw, th);
                            for y in 0..th {
                                for x in 0..tw {
                                    let a = rgba.get_pixel(min_x + x, min_y + y)[3];
                                    out.put_pixel(x, y, Rgba([255, 255, 255, a]));
                                }
                            }
                            if let Ok(webp) = encode_webp(&DynamicImage::ImageRgba8(out)) {
                                let rel = format!("logos/{}.webp", feed_id);
                                if tokio::fs::write(media_dir.join(&rel), &webp).await.is_ok() {
                                    return (Some(rel), "webp_white_alpha".to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    (None, "wordmark_only".to_string())
}

/// Daily Image Garbage Collector (Section 6.5). Never deletes `/data/media/logos/*`.
pub async fn run_image_gc(pool: &PgPool, media_dir: &Path) -> anyhow::Result<usize> {
    let rows = sqlx::query(
        r#"
        SELECT a.id, a.local_image_path
        FROM broadsheet_articles a
        WHERE a.local_image_path IS NOT NULL
          AND a.local_image_path LIKE 'thumbnails/%'
          AND NOT EXISTS (
              SELECT 1 FROM broadsheet_user_article_states uas
              WHERE uas.article_id = a.id AND uas.bookmarked_at IS NOT NULL
          )
          AND (
              a.published_at < now() - interval '30 days'
              OR (
                  EXISTS (SELECT 1 FROM broadsheet_user_subscriptions us WHERE us.feed_id = a.feed_id)
                  AND NOT EXISTS (
                      SELECT 1
                      FROM broadsheet_user_subscriptions us
                      LEFT JOIN broadsheet_user_article_states uas
                          ON uas.user_id = us.user_id AND uas.article_id = a.id
                      WHERE us.feed_id = a.feed_id
                        AND (uas.first_seen_at IS NULL OR uas.first_seen_at >= now() - interval '14 days')
                  )
              )
          )
        "#,
    )
    .fetch_all(pool)
    .await?;

    let mut deleted = 0usize;
    for row in rows {
        let article_id: Uuid = row.get("id");
        let path: String = row.get("local_image_path");
        if !path.starts_with("thumbnails/") {
            continue;
        }
        let full = media_dir.join(&path);
        if let Err(e) = tokio::fs::remove_file(&full).await {
            if e.kind() != std::io::ErrorKind::NotFound {
                warn!(path = %path, error = %e, "Failed removing GC thumbnail");
            }
        }
        sqlx::query(
            r#"
            UPDATE broadsheet_articles
            SET local_image_path = NULL,
                hero_image_eligible = FALSE,
                hero_visual_approved = FALSE,
                updated_at = now()
            WHERE id = $1
            "#,
        )
        .bind(article_id)
        .execute(pool)
        .await?;
        deleted += 1;
    }

    // Also prune cached on-demand inline proxy images older than 7 days
    let proxy_dir = media_dir.join("proxy");
    if let Ok(mut entries) = tokio::fs::read_dir(&proxy_dir).await {
        let cutoff = SystemTime::now()
            .checked_sub(Duration::from_secs(7 * 86_400))
            .unwrap_or(SystemTime::UNIX_EPOCH);
        while let Ok(Some(entry)) = entries.next_entry().await {
            if let Ok(meta) = entry.metadata().await {
                if let Ok(modified) = meta.modified() {
                    if modified < cutoff {
                        if tokio::fs::remove_file(entry.path()).await.is_ok() {
                            deleted += 1;
                        }
                    }
                }
            }
        }
    }

    if deleted > 0 {
        info!(deleted = deleted, "Daily image GC purged expired thumbnails and proxy cache");
    }
    Ok(deleted)
}

/// RFC 2104 HMAC-SHA256 using the existing `sha2` crate (no extra dependencies).
fn hmac_sha256_hex(secret: &str, message: &str) -> String {
    const BLOCK_SIZE: usize = 64;
    let key_bytes = secret.as_bytes();
    let mut key_block = [0u8; BLOCK_SIZE];
    if key_bytes.len() > BLOCK_SIZE {
        let hashed = Sha256::digest(key_bytes);
        key_block[..hashed.len()].copy_from_slice(&hashed);
    } else {
        key_block[..key_bytes.len()].copy_from_slice(key_bytes);
    }

    let mut ipad = [0x36u8; BLOCK_SIZE];
    let mut opad = [0x5cu8; BLOCK_SIZE];
    for i in 0..BLOCK_SIZE {
        ipad[i] ^= key_block[i];
        opad[i] ^= key_block[i];
    }

    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(message.as_bytes());
    let inner_hash = inner.finalize();

    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(inner_hash);
    let mac = outer.finalize();
    // 128-bit truncated hex MAC (32 chars)
    hex::encode(&mac[..16])
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn build_proxy_image_path(secret: &str, raw_url: &str) -> String {
    let encoded = URL_SAFE_NO_PAD.encode(raw_url.as_bytes());
    let sig = hmac_sha256_hex(secret, raw_url);
    format!("/news/api/v1/media/proxy?u={}&sig={}", encoded, sig)
}

/// Rewrites external `<img src="https://...">` URLs inside article `content_html`
/// to HMAC-signed same-origin `/news/api/v1/media/proxy` URLs so the browser never
/// makes direct requests to third-party publisher image CDNs.
pub fn rewrite_inline_images_to_proxy(html: &str, secret: &str) -> String {
    let img_re = Regex::new(
        r#"(?i)(<img\b[^>]*?\bsrc\s*=\s*)(?:"(https?://[^"]+)"|'(https?://[^']+)')"#,
    )
    .expect("valid img src regex");
    img_re
        .replace_all(html, |caps: &regex::Captures| {
            let prefix = &caps[1];
            let url = caps
                .get(2)
                .or_else(|| caps.get(3))
                .map(|m| m.as_str())
                .unwrap_or("");
            let decoded_url = url.replace("&amp;", "&");
            let proxied = build_proxy_image_path(secret, &decoded_url);
            format!("{}\"{}\"", prefix, proxied)
        })
        .into_owned()
}

fn is_disallowed_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.is_unspecified()
                || (v4.octets()[0] == 100 && (v4.octets()[1] & 0b1100_0000) == 64) // CGNAT 100.64.0.0/10
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_multicast()
                || v6.is_unspecified()
                || (v6.segments()[0] & 0xfe00) == 0xfc00 // ULA fc00::/7
                || (v6.segments()[0] & 0xffc0) == 0xfe80 // link-local fe80::/10
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct ProxyImageQuery {
    pub u: String,
    pub sig: String,
}

/// On-demand, HMAC-signed inline image proxy with SSRF protection, tracking-pixel rejection,
/// and 7-day local disk cache under `/data/media/proxy/`.
pub async fn proxy_inline_image(
    State(state): State<AppState>,
    Query(q): Query<ProxyImageQuery>,
) -> Response {
    let raw_bytes = match URL_SAFE_NO_PAD.decode(q.u.as_bytes()) {
        Ok(b) => b,
        Err(_) => return StatusCode::BAD_REQUEST.into_response(),
    };
    let target_url = match String::from_utf8(raw_bytes) {
        Ok(s) => s,
        Err(_) => return StatusCode::BAD_REQUEST.into_response(),
    };

    let expected_sig = hmac_sha256_hex(&state.config.session_secret, &target_url);
    if !constant_time_eq(q.sig.as_bytes(), expected_sig.as_bytes()) {
        return StatusCode::FORBIDDEN.into_response();
    }

    let parsed = match Url::parse(&target_url) {
        Ok(u) if u.scheme() == "http" || u.scheme() == "https" => u,
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    let host = match parsed.host_str() {
        Some(h) if !h.is_empty() => h,
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    let port = parsed.port_or_known_default().unwrap_or(443);

    // SSRF guard: resolve host and reject private/loopback/link-local addresses
    match tokio::net::lookup_host((host, port)).await {
        Ok(addrs) => {
            let mut any = false;
            for addr in addrs {
                any = true;
                if is_disallowed_ip(addr.ip()) {
                    return StatusCode::FORBIDDEN.into_response();
                }
            }
            if !any {
                return StatusCode::BAD_GATEWAY.into_response();
            }
        }
        Err(_) => return StatusCode::BAD_GATEWAY.into_response(),
    }

    let cache_key = hex::encode(Sha256::digest(target_url.as_bytes()));
    let proxy_dir = state.config.media_dir.join("proxy");
    let data_path = proxy_dir.join(format!("{}.bin", cache_key));
    let ct_path = proxy_dir.join(format!("{}.ct", cache_key));

    // Serve from local disk cache if present
    if let (Ok(bytes), Ok(ct)) = (
        tokio::fs::read(&data_path).await,
        tokio::fs::read_to_string(&ct_path).await,
    ) {
        let ct_trimmed = ct.trim();
        let mut resp = bytes.into_response();
        if let Ok(hv) = HeaderValue::from_str(ct_trimmed) {
            resp.headers_mut().insert(header::CONTENT_TYPE, hv);
        }
        resp.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("public, max-age=604800, immutable"),
        );
        resp.headers_mut().insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        return resp;
    }

    // Fetch upstream on demand (no cookies, no referrer, 10s timeout)
    let upstream = match state
        .http
        .get(&target_url)
        .timeout(Duration::from_secs(10))
        .send()
        .await
    {
        Ok(r) if r.status().is_success() => r,
        _ => return StatusCode::BAD_GATEWAY.into_response(),
    };

    if let Some(len) = upstream.content_length() {
        if len as usize > MAX_IMAGE_BYTES {
            return StatusCode::PAYLOAD_TOO_LARGE.into_response();
        }
    }

    let raw_ct = upstream
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_lowercase();

    // Allow raster images only (block HTML, JS, and SVG)
    let allowed_ct = match raw_ct.as_str() {
        "image/jpeg" | "image/jpg" => "image/jpeg",
        "image/png" => "image/png",
        "image/webp" => "image/webp",
        "image/gif" => "image/gif",
        "image/avif" => "image/avif",
        _ => return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response(),
    };

    let bytes = match upstream.bytes().await {
        Ok(b) if !b.is_empty() && b.len() <= MAX_IMAGE_BYTES => b,
        _ => return StatusCode::BAD_GATEWAY.into_response(),
    };

    // Reject tiny tracking pixels (< 20x20)
    if let Ok(dims) = imagesize::blob_size(&bytes) {
        if dims.width < 20 || dims.height < 20 {
            return StatusCode::NOT_FOUND.into_response();
        }
    }

    let _ = tokio::fs::create_dir_all(&proxy_dir).await;
    let _ = tokio::fs::write(&data_path, &bytes).await;
    let _ = tokio::fs::write(&ct_path, allowed_ct.as_bytes()).await;

    let mut resp = bytes.to_vec().into_response();
    resp.headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(allowed_ct));
    resp.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("public, max-age=604800, immutable"),
    );
    resp.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    resp
}
