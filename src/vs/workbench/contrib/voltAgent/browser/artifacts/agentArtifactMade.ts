/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append, addDisposableListener } from '../../../../../base/browser/dom.js';
import { Disposable, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { basename } from '../../../../../base/common/path.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IVoltArtifactVersion } from '../../../../../platform/voltArtifacts/common/voltArtifacts.js';
import { stepsByPlace } from '../../common/artifactMade.js';

/** Under the version list: who made the version on show, from what, step by step, and what its checks said. */
export class AgentArtifactMade extends Disposable {

	private readonly link = this._register(new MutableDisposable());

	constructor(
		private readonly host: HTMLElement,
		@IOpenerService private readonly openerService: IOpenerService,
	) {
		super();
		host.classList.add('volt-artifact-made');
	}

	show(version: IVoltArtifactVersion): void {
		const { made } = version;
		this.link.clear();
		this.host.replaceChildren();
		this.host.classList.toggle('hidden', !made);
		if (!made) {
			return;
		}
		append(this.host, $('.volt-artifact-history-title')).textContent = localize('voltArtifacts.made', "How It Was Made");
		const body = append(this.host, $('.body'));
		const row = (label: string, value?: string) => {
			append(body, $('span.label')).textContent = label;
			const cell = append(body, $('.value'));
			if (value) {
				cell.textContent = value;
			}
			return cell;
		};
		if (made.by) {
			row(localize('voltArtifacts.madeBy', "Agent"), made.by);
		}
		if (version.changeDescription) {
			row(localize('voltArtifacts.madeFor', "Request"), version.changeDescription);
		}
		if (made.source) {
			const source = made.source;
			const open = append(row(localize('voltArtifacts.madeFrom', "Source")), $<HTMLAnchorElement>('a'));
			open.textContent = basename(source);
			open.title = source;
			open.tabIndex = 0;
			open.setAttribute('role', 'link');
			const go = () => void this.openerService.open(URI.file(source), { openToSide: false });
			const click = addDisposableListener(open, 'click', go);
			const key = addDisposableListener(open, 'keydown', e => {
				if (e.key === 'Enter') {
					go();
				}
			});
			this.link.value = { dispose: () => { click.dispose(); key.dispose(); } };
		}
		if (made.facts.length) {
			const cell = row(localize('voltArtifacts.madeFacts', "Result"));
			for (const fact of made.facts) {
				append(cell, $('div')).textContent = fact;
			}
		}
		if (made.checked !== undefined) {
			const open = made.problems ?? [];
			const cell = row(localize('voltArtifacts.madeChecks', "Checks"));
			cell.classList.toggle('warn', !made.checked || open.length > 0);
			append(cell, $('div')).textContent = !made.checked ? localize('voltArtifacts.unchecked', "Not checked")
				: open.length ? localize('voltArtifacts.openProblems', "{0} left open", open.length) : localize('voltArtifacts.passed', "Passed");
			for (const problem of open) {
				append(cell, $('div.problem')).textContent = problem;
			}
		}
		if (made.steps?.length) {
			const cell = row(localize('voltArtifacts.madeSteps', "Changes"));
			for (const step of stepsByPlace(made.steps)) {
				append(cell, $('div')).textContent = step;
			}
			cell.title = made.steps.slice(0, 40).join('\n');
		}
	}
}
