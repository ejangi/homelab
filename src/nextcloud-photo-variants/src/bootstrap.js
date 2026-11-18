// SPDX-License-Identifier: AGPL-3.0-or-later
import { registerDavProperty } from '@nextcloud/files/dav'

// Use the existing nc namespace: Photos' SEARCH XML declares it explicitly.
registerDavProperty('nc:hidden')
registerDavProperty('nc:photo-variants-prefer-edited')

import { startOriginalControls } from './originals.js'
startOriginalControls()

import { startPeopleLayoutFix } from './people-layout.js'
void startPeopleLayoutFix()
