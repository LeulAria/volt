#!/usr/bin/env node
/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const USAGE = `usage:
  volt-link id --dir D
  volt-link serve --dir D --forward 127.0.0.1:PORT [--relay URL]... [--relay-quic-port N]
                  [--trust ID[:grant,grant]]... [--gateway TICKET] [--name LABEL]
  volt-link connect TICKET_OR_ID|- --dir D [--listen 127.0.0.1:PORT] [--target volt|ssh|port:N]...
                  [--relay URL]... [--label NAME]
  volt-link bench TICKET_OR_ID|- --dir D [--mb 64] [--seconds 10]
  volt-link gateway --dir D --listen 127.0.0.1:PORT --domain DOMAIN [--relay URL]...

A ticket given as "-" is read from the first line of stdin (use it for tickets with a secret).
Every command prints JSON lines on stdout and logs on stderr.`;

const [command, ...argv] = process.argv.slice(2);

function fail(err) {
	const message = String(err?.message ?? err).replace(/\s+/g, ' ').slice(0, 300);
	process.stdout.write(JSON.stringify({ event: 'error', message }) + '\n');
	process.stderr.write(`[volt-link] ${message}\n`);
	process.exit(1);
}

async function main() {
	switch (command) {
		case 'id': {
			const { parseArgs } = await import('../src/util.mjs');
			const { endpointIdOf } = await import('../src/endpoint.mjs');
			const { flags } = parseArgs(argv, { 'dir': 'string', 'key-file': 'string' });
			if (!flags.dir && !flags['key-file']) { throw new Error('--dir is required'); }
			process.stdout.write(JSON.stringify({ id: endpointIdOf({ dir: flags.dir, keyFile: flags['key-file'] }) }) + '\n');
			return;
		}
		case 'serve':
			return (await import('../src/serve.mjs')).runServe(argv);
		case 'connect':
			return (await import('../src/connect.mjs')).runConnect(argv);
		case 'bench':
			await (await import('../src/bench.mjs')).runBench(argv);
			process.exit(0);
			return;
		case 'gateway': {
			const { runGateway } = await import('../src/gateway.mjs');
			return runGateway(argv);
		}
		case undefined:
		case 'help':
		case '--help':
		case '-h':
			process.stdout.write(USAGE + '\n');
			return;
		default:
			process.stderr.write(USAGE + '\n');
			throw new Error(`unknown command: ${command}`);
	}
}

process.on('unhandledRejection', err => {
	process.stderr.write(`[volt-link] ${String(err?.message ?? err).slice(0, 300)}\n`);
});
main().catch(fail);
