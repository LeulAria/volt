/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Resolves `volt-machine+<id>`: a window whose files, terminals and extensions run on a Volt cloud
// machine. The workbench (`volt.cloud.resolveMachine`) knows the machine and keeps the main
// process's pinned TLS tunnel to it; this connects through that tunnel's loopback port, with a
// single-use ticket per connection (`volt.cloud.tunnelTicket`). The session stays in the main process.

import * as net from 'net';
import * as vscode from 'vscode';
import { UpgradeRewriter } from './upgrade';

const AUTHORITY_PREFIX = 'volt-machine';
const RESOLVE_COMMAND = 'volt.cloud.resolveMachine';
const TICKET_COMMAND = 'volt.cloud.tunnelTicket';
const LOOPBACK = '127.0.0.1';
const CONNECT_TIMEOUT = 15_000;

/** What `volt.cloud.resolveMachine` returns for a machine that can be reached. */
interface IMachineResolve {
	/** The loopback port of the main process's tunnel to the machine. */
	readonly tunnelPort: number;
	/** The connection token of the machine's VS Code server. */
	readonly workbenchToken: string;
	readonly label: string;
	/** Set instead of the rest when the machine is gone for good. */
	readonly state?: string;
}

let output: vscode.OutputChannel | undefined;

function log(message: string): void {
	output ??= vscode.window.createOutputChannel('Volt Machines');
	output.appendLine(message);
}

export function activate(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.workspace.registerRemoteAuthorityResolver(AUTHORITY_PREFIX, { resolve }),
		{ dispose: () => output?.dispose() },
	);
}

async function resolve(authority: string, _context: vscode.RemoteAuthorityResolverContext): Promise<vscode.ResolverResult> {
	const id = machineId(authority);
	if (!id) {
		throw vscode.RemoteAuthorityResolverError.NotAvailable(`"${authority}" is not a Volt cloud machine.`, false);
	}
	let machine: IMachineResolve | undefined;
	try {
		machine = await vscode.commands.executeCommand<IMachineResolve | undefined>(RESOLVE_COMMAND, id);
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		if (isTerminated(reason)) {
			throw vscode.RemoteAuthorityResolverError.NotAvailable(`The cloud machine ${id} was terminated.`, false);
		}
		throw vscode.RemoteAuthorityResolverError.TemporarilyNotAvailable(`Volt could not reach the cloud machine ${id}: ${reason}`);
	}
	if (machine && isTerminated(machine.state ?? '')) {
		throw vscode.RemoteAuthorityResolverError.NotAvailable(`The cloud machine ${id} was terminated.`, false);
	}
	if (!machine || !Number.isInteger(machine.tunnelPort) || machine.tunnelPort <= 0) {
		throw vscode.RemoteAuthorityResolverError.TemporarilyNotAvailable(`The cloud machine ${id} is not ready yet. It may still be starting, or this window is not connected to it.`);
	}
	const resolved = machine;
	return new vscode.ManagedResolvedAuthority(() => makeConnection(id, resolved), resolved.workbenchToken || undefined);
}

/** `volt-machine+w3f9a1c` is `w3f9a1c`. */
function machineId(authority: string): string | undefined {
	const plus = authority.indexOf('+');
	const id = plus === -1 ? '' : authority.slice(plus + 1);
	return authority.slice(0, plus) === AUTHORITY_PREFIX && /^[A-Za-z0-9._-]+$/.test(id) ? id : undefined;
}

function isTerminated(text: string): boolean {
	return /\bterminated\b/i.test(text);
}

/** One connection to the machine's server through the tunnel. Plain TCP, on loopback only. */
async function makeConnection(id: string, machine: IMachineResolve): Promise<vscode.ManagedMessagePassing> {
	// Every connection (and every reconnection) needs its own ticket: the tunnel accepts one once.
	const ticket = await vscode.commands.executeCommand<string | undefined>(TICKET_COMMAND, id);
	if (typeof ticket !== 'string' || !ticket) {
		throw new Error(`Volt could not get a connection ticket for the cloud machine ${id}.`);
	}
	log(`volt-machine: connecting ${id} via ${LOOPBACK}:${machine.tunnelPort}`);

	const dataEmitter = new vscode.EventEmitter<Uint8Array>();
	const closeEmitter = new vscode.EventEmitter<Error | undefined>();
	const endEmitter = new vscode.EventEmitter<void>();
	const rewriter = new UpgradeRewriter({ tunnelPort: machine.tunnelPort, ticket });
	const socket = net.connect({ host: LOOPBACK, port: machine.tunnelPort });
	socket.setNoDelay(true);

	let closed = false;
	const close = (error: Error | undefined) => {
		if (closed) {
			return;
		}
		closed = true;
		closeEmitter.fire(error);
		socket.destroy();
		dataEmitter.dispose();
		endEmitter.dispose();
		closeEmitter.dispose();
	};

	return new Promise<vscode.ManagedMessagePassing>((resolveConnection, reject) => {
		let connected = false;
		const timer = setTimeout(() => socket.destroy(new Error(`The tunnel to the cloud machine ${id} did not answer.`)), CONNECT_TIMEOUT);
		socket.on('connect', () => {
			connected = true;
			clearTimeout(timer);
			resolveConnection({
				onDidReceiveMessage: dataEmitter.event,
				onDidClose: closeEmitter.event,
				onDidEnd: endEmitter.event,
				send: data => {
					if (closed) {
						return;
					}
					try {
						const out = rewriter.push(data);
						if (out) {
							socket.write(out);
						}
					} catch (err) {
						close(err);
					}
				},
				end: () => socket.end(),
				drain: () => new Promise<void>(done => {
					if (closed || socket.writableLength === 0) {
						return done();
					}
					socket.once('drain', done);
					socket.once('close', done);
				}),
			});
		});
		socket.on('data', chunk => dataEmitter.fire(chunk));
		socket.on('end', () => endEmitter.fire());
		socket.on('error', err => {
			clearTimeout(timer);
			log(`volt-machine: ${id} connection error: ${err.message}`);
			if (!connected) {
				reject(err);
			}
			close(err);
		});
		socket.on('close', () => {
			clearTimeout(timer);
			if (!connected) {
				reject(new Error(`The tunnel to the cloud machine ${id} closed.`));
			}
			close(undefined);
		});
	});
}
