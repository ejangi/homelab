<?php
// SPDX-License-Identifier: AGPL-3.0-or-later
return ['routes' => [
    ['name'=>'variant#page','url'=>'/','verb'=>'GET'],
    ['name'=>'variant#stack','url'=>'/stacks/{fileId}','verb'=>'GET'],
    ['name'=>'variant#change','url'=>'/stacks/{fileId}','verb'=>'POST'],
    ['name'=>'variant#suggestions','url'=>'/suggestions','verb'=>'GET'],
    ['name'=>'variant#decide','url'=>'/suggestions','verb'=>'POST'],
    ['name'=>'variant#download','url'=>'/files/{fileId}/download','verb'=>'GET'],
    ['name' => 'original#info', 'url' => '/originals/{editedId}', 'verb' => 'GET'],
    ['name' => 'original#download', 'url' => '/originals/{editedId}/{originalId}/download', 'verb' => 'GET'],
]];
