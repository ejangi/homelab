<?php
declare(strict_types=1);
// SPDX-License-Identifier: AGPL-3.0-or-later
namespace OCA\PhotoVariants\Controller;
use OCA\PhotoVariants\Service\OriginalsService;
use OCP\AppFramework\Controller;
use OCP\AppFramework\Http\Attribute\NoAdminRequired;
use OCP\AppFramework\Http\Attribute\NoCSRFRequired;
use OCP\AppFramework\Http\JSONResponse;
use OCP\AppFramework\Http\FileDisplayResponse;
use OCP\IRequest;
class OriginalController extends Controller {
    public function __construct(IRequest $request, private OriginalsService $originals) { parent::__construct('photo_variants', $request); }
    #[NoAdminRequired]
    #[NoCSRFRequired]
    public function info(int $editedId): JSONResponse {
        $response = new JSONResponse(['originals' => $this->originals->forEdited([$editedId])[$editedId] ?? []]);
        $response->addHeader('Cache-Control', 'private, no-store');
        return $response;
    }
    #[NoAdminRequired]
    #[NoCSRFRequired]
    public function download(int $editedId, int $originalId): FileDisplayResponse|JSONResponse {
        $file = $this->originals->download($editedId, $originalId);
        if ($file === null) { return new JSONResponse(['message' => 'Original unavailable'], 404); }
        $response = new FileDisplayResponse($file);
        $extension = preg_replace('/[^a-zA-Z0-9]/', '', pathinfo($file->getName(), PATHINFO_EXTENSION));
        $response->addHeader('Content-Disposition', 'attachment; filename="original.' . $extension . '"; filename*=UTF-8\'\'' . rawurlencode($file->getName()));
        $response->addHeader('Content-Type', $file->getMimetype());
        $response->addHeader('Cache-Control', 'private, no-store');
        $response->addHeader('X-Content-Type-Options', 'nosniff');
        return $response;
    }
}
