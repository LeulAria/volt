/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveDocument } from '../../../../../base/browser/dom.js';

/**
 * The Changes bar's icons: Aria Icons' Lucide outlines (ISC) on a 24px grid, drawn as SVG in the
 * text color. A codicon's stroke is fixed by its font and its color by whichever rule wins; these
 * take both from where they sit.
 */
const PATHS = {
	/** `lucide:file-pen-line`: edits waiting for Keep or Undo. */
	pending: ['m18.226 5.226-2.52-2.52A2.4 2.4 0 0 0 14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-.351', 'M21.378 12.626a1 1 0 0 0-3.004-3.004l-4.01 4.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z', 'M8 18h1'],
	/** `lucide:git-compare-arrows`: the last turn against what was there before it. */
	lastTurn: ['M2 6a3 3 0 1 0 6 0a3 3 0 1 0-6 0', 'M12 6h5a2 2 0 0 1 2 2v7', 'm15 9-3-3 3-3', 'M16 18a3 3 0 1 0 6 0a3 3 0 1 0-6 0', 'M12 18H7a2 2 0 0 1-2-2V9', 'm9 15 3 3-3 3'],
	/** `lucide:file-diff`. */
	uncommitted: ['M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z', 'M9 10h6', 'M12 13V7', 'M9 17h6'],
	/** `lucide:square-plus`. */
	staged: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M8 12h8', 'M12 8v8'],
	/** `lucide:square-dot`. */
	unstaged: ['M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z', 'M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0'],
	/** `lucide:history`: an earlier turn. */
	turn: ['M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8', 'M3 3v5h5', 'M12 7v5l4 2'],
	/** `lucide:git-commit-horizontal`. */
	commit: ['M9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0', 'M3 12h6', 'M15 12h6'],
	/** `lucide:bug`: Find Issues. */
	findIssues: ['M12 20v-9', 'M14 7a4 4 0 0 1 4 4v3a6 6 0 0 1-12 0v-3a4 4 0 0 1 4-4z', 'M14.12 3.88 16 2', 'M21 21a4 4 0 0 0-3.81-4', 'M21 5a4 4 0 0 1-3.55 3.97', 'M22 13h-4', 'M3 21a4 4 0 0 1 3.81-4', 'M3 5a4 4 0 0 0 3.55 3.97', 'M6 13H2', 'm8 2 1.88 1.88', 'M9 7.13V6a3 3 0 1 1 6 0v1.13'],
	/** `lucide:pencil-line`: Find Issues with instructions of your own. */
	instructions: ['M13 21h8', 'm15 5 4 4', 'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z'],
	/** `lucide:cloud-upload`. */
	push: ['M12 13v8', 'M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242', 'm8 17 4-4 4 4'],
	/** `lucide:cloud-download`. */
	pull: ['M12 13v8l-4-4', 'm12 21 4-4', 'M4.393 15.269A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.436 8.284'],
	/** `lucide:git-pull-request-create-arrow`. */
	createPr: ['M2 6a3 3 0 1 0 6 0a3 3 0 1 0-6 0', 'M5 9v12', 'm15 9-3-3 3-3', 'M12 6h5a2 2 0 0 1 2 2v3', 'M19 15v6', 'M22 18h-6'],
} as const;

export type AgentChangesIconName = keyof typeof PATHS;

const SVG_NS = 'http://www.w3.org/2000/svg';

/** `size` in px; `strokeWidth` on the 24px grid (2 is Lucide's own, 1.75 reads as 1px at 14px). */
export function createAgentChangesIcon(name: AgentChangesIconName, size = 14, strokeWidth = 1.75): SVGSVGElement {
	const doc = getActiveDocument();
	const svg = doc.createElementNS(SVG_NS, 'svg');
	svg.classList.add('volt-agent-changes-icon');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', String(size));
	svg.setAttribute('height', String(size));
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', String(strokeWidth));
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	for (const d of PATHS[name]) {
		const path = doc.createElementNS(SVG_NS, 'path');
		path.setAttribute('d', d);
		svg.appendChild(path);
	}
	return svg;
}
