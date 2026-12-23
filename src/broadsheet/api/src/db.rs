use anyhow::Context;
use sqlx::{postgres::PgPoolOptions, PgPool};
use tracing::info;

const MIGRATIONS: &[(&str, &str)] = &[
    (
        "001_initial_schema",
        include_str!("../migrations/001_initial_schema.sql"),
    ),
    (
        "002_breaking_alerts",
        include_str!("../migrations/002_breaking_alerts.sql"),
    ),
];

pub async fn connect_and_migrate(database_url: &str) -> anyhow::Result<PgPool> {
    let pool = PgPoolOptions::new()
        .max_connections(16)
        .connect(database_url)
        .await
        .context("Failed to connect to Postgres")?;

    run_migrations(&pool).await?;
    Ok(pool)
}

pub async fn run_migrations(pool: &PgPool) -> anyhow::Result<()> {
    sqlx::query(
        r#"
        CREATE TABLE IF NOT EXISTS broadsheet_schema_migrations (
            version TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
        "#,
    )
    .execute(pool)
    .await
    .context("Failed to ensure broadsheet_schema_migrations table")?;

    for (version, sql) in MIGRATIONS {
        let already: Option<(String,)> = sqlx::query_as(
            "SELECT version FROM broadsheet_schema_migrations WHERE version = $1",
        )
        .bind(version)
        .fetch_optional(pool)
        .await?;

        if already.is_some() {
            continue;
        }

        info!(version = %version, "Applying Broadsheet database migration");
        let mut tx = pool.begin().await?;
        sqlx::raw_sql(sql).execute(&mut *tx).await.with_context(|| {
            format!("Failed applying Broadsheet migration {}", version)
        })?;
        sqlx::query("INSERT INTO broadsheet_schema_migrations (version) VALUES ($1)")
            .bind(version)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
    }

    Ok(())
}
