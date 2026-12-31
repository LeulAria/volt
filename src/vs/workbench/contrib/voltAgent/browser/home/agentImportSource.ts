/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../../base/browser/dom.js';
import { createBrandIcon } from '../../../../services/voltRuntime/browser/providers/providerBrands.js';

/** Letter marks for the apps that are no provider of Volt's, on a 24 unit grid. */
const MARKS: Readonly<Record<string, string>> = {
	// "T3"
	t3code: 'M1.5 5.5h9.6v2.7H7.8v10.3H4.8V8.2H1.5zM12.6 5.5h9.6v2.4l-3.5 3.6c2.3.3 3.8 1.7 3.8 3.7 0 2.300-1.900 3.700-4.900 3.700-2.300 0-4.100-.8-5.200-2.200l2-1.800c.8.9 1.800 1.400 3.100 1.400 1.200 0 1.900-.5 1.900-1.300 0-.9-.8-1.400-2.300-1.400h-1.300v-2l3-3.300h-6.200z',
	// "S"
	synara: 'M12.2 3.500c2.700 0 4.900.9 6.400 2.500l-2.100 2.100c-1.200-1.100-2.600-1.700-4.300-1.700-1.900 0-3 .7-3 1.900 0 1.100.9 1.600 3.600 2.200 3.900.8 6 2.100 6 4.900 0 3.100-2.600 5.100-6.700 5.100-3 0-5.500-1-7.200-2.900l2.200-2.100c1.300 1.400 3 2.100 5.100 2.100 2.200 0 3.500-.7 3.500-2 0-1.100-1-1.600-3.700-2.200-3.800-.8-5.900-2.100-5.900-4.900 0-3 2.500-5 6.100-5z',
};

/** The mark of the app a chat was imported from. */
export function createImportSourceIcon(source: string, size = 14): HTMLElement {
	const path = Object.prototype.hasOwnProperty.call(MARKS, source) ? MARKS[source] : undefined;
	if (!path) {
		return createBrandIcon(source, size);
	}
	const host = $('span.volt-brand-icon');
	host.style.width = `${size}px`;
	host.style.height = `${size}px`;
	const svg = host.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', String(size));
	svg.setAttribute('height', String(size));
	svg.setAttribute('aria-hidden', 'true');
	const shape = host.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
	shape.setAttribute('d', path);
	shape.setAttribute('fill', 'currentColor');
	svg.appendChild(shape);
	host.appendChild(svg);
	return host;
}
