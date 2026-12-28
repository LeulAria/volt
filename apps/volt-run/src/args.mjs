/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Volt ADK. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { parseArgs } from 'node:util';
import { CHANNELS } from './paths.mjs';

export const COMMANDS = ['start', 'stop', 'status', 'pair', 'tunnel', 'devices', 'clean'];
export const TUNNELS = ['cloudflare', 'ssh'];
export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'critical', 'off'];
/** The port on your server an SSH tunnel listens on unless you say another (Add a Device uses the same). */
export const DEFAULT_SSH_PORT = 8799;

export const USAGE = `Usage: npx volt-run [command] [options]

Volt in your browser. Runs Volt on this computer and opens it in a browser tab: the same
agents, chats, files and terminals as the Volt app. If Volt is already running, it opens that one.

Commands:
  start                  start Volt and open it (the default)
  stop                   stop Volt's agent server
  status                 show whether Volt is running, where, and from which build
  pair                   show a QR code, link and pairing code for a phone or another computer
  tunnel [kind]          open a tunnel (cloudflare or ssh), so devices on other networks can pair
  tunnel stop [kind]     close the tunnels, or one of them
  devices                list paired devices
  devices remove <id>    remove a paired device (it is signed out within seconds)
  clean                  delete the Volt builds volt-run downloaded

Options:
  -p, --port <n>         listen on this port (default: the profile's own, 47100-47899)
      --host <addr>      listen on this address; 0.0.0.0 lets phones and computers on your
                         Wi-Fi or tailnet pair with Volt (they need a pairing code)
      --tunnel <kind>    with start or pair: open a tunnel first. cloudflare gives a private
                         https link, no account needed; ssh goes through a server of yours
      --ssh <target>     the server for an SSH tunnel: you@server, host:2222 or a Host from
                         ~/.ssh/config
      --ssh-port <n>     the port devices open on that server (default: ${DEFAULT_SSH_PORT})
      --ssh-url <url>    what devices open when it is not http://<server>:<port>
      --no-open          don't open the browser
  -d, --detach           start Volt in the background and return; it stops by itself after
                         15 minutes with no browser or window connected
      --profile <dir>    use this Volt profile (default: the Volt app's own, so chats are shared)
      --app <path>       run this Volt build: Volt.app, an install folder or a Volt checkout
      --download         use a downloaded build even when Volt is installed
      --release <v>      download this Volt version, or "latest"
      --channel <c>      stable, beta or nightly (default: stable)
      --log <level>      the agent server's log level: ${LOG_LEVELS.join(', ')}
      --verbose          print the agent server's log as it runs
  -v, --version          print the version
  -h, --help             print this help

Environment:
  BROWSER=none           never open a browser; BROWSER=<command> opens with that command
  VOLT_RUN_CACHE         where downloaded builds go (default: ~/.volt/runtime)
`;

/**
 * @param {string[]} argv
 * @returns {{ command: string, action?: string, target?: string, port?: number, host?: string, tunnel?: string, ssh?: { target: string, remotePort: number, publicUrl?: string }, open: boolean, detach: boolean, profile?: string, app?: string, download: boolean, release?: string, channel?: string, log?: string, verbose: boolean, help: boolean, version: boolean }}
 */
export function parseCli(argv) {
	const { values, positionals } = parseArgs({
		args: argv,
		allowPositionals: true,
		strict: true,
		options: {
			port: { type: 'string', short: 'p' },
			host: { type: 'string' },
			tunnel: { type: 'string' },
			ssh: { type: 'string' },
			'ssh-port': { type: 'string' },
			'ssh-url': { type: 'string' },
			'no-open': { type: 'boolean' },
			detach: { type: 'boolean', short: 'd' },
			profile: { type: 'string' },
			app: { type: 'string' },
			download: { type: 'boolean' },
			release: { type: 'string' },
			channel: { type: 'string' },
			log: { type: 'string' },
			verbose: { type: 'boolean' },
			version: { type: 'boolean', short: 'v' },
			help: { type: 'boolean', short: 'h' },
			// Tests and mirrors: read release manifests from another update feed.
			feed: { type: 'string' },
		},
	});
	const [command = 'start', ...extra] = positionals;
	if (command === 'help') {
		return { ...defaults(), help: true };
	}
	if (!COMMANDS.includes(command)) {
		throw new Error(`Unknown command "${command}". Commands: ${COMMANDS.join(', ')}.`);
	}
	// What a command takes after its name: "tunnel cloudflare", "tunnel stop ssh", "devices remove <id>".
	let action;
	let target;
	let tunnel = values.tunnel;
	if (command === 'tunnel') {
		if (extra[0] === 'stop') {
			action = 'stop';
			target = extra[1];
			if (target !== undefined && !TUNNELS.includes(target)) {
				throw new Error(`"tunnel stop" takes ${TUNNELS.join(' or ')}, not "${target}".`);
			}
			extra.splice(0, 2);
		} else if (extra.length) {
			if (tunnel !== undefined && tunnel !== extra[0]) {
				throw new Error(`Say the tunnel once: "tunnel ${extra[0]}" or --tunnel ${tunnel}.`);
			}
			tunnel = extra.shift();
		}
		action ??= tunnel || values.ssh ? 'start' : 'status';
	} else if (command === 'devices' && extra.length) {
		if (extra[0] !== 'remove' || !extra[1]) {
			throw new Error('"devices" takes nothing (it lists them) or "remove <id>".');
		}
		action = 'remove';
		target = extra[1];
		extra.splice(0, 2);
	}
	if (extra.length) {
		throw new Error(`Unexpected argument "${extra[0]}".`);
	}
	let port;
	if (values.port !== undefined) {
		port = portNumber('--port', values.port);
	}
	if (values.host !== undefined && !values.host.trim()) {
		throw new Error('--host takes an address, such as 127.0.0.1 or 0.0.0.0.');
	}
	// The server and Volt's windows know this computer as 127.0.0.1 only: any other name counts as the network.
	const host = values.host === undefined ? undefined : /^(localhost|::1|\[::1\])$/i.test(values.host.trim()) ? '127.0.0.1' : values.host.trim();
	if (values.ssh !== undefined) {
		if (!values.ssh.trim()) {
			throw new Error('--ssh takes a server, such as you@server.example.com.');
		}
		tunnel ??= 'ssh';
	}
	if (tunnel !== undefined && !TUNNELS.includes(tunnel)) {
		throw new Error(`${command === 'tunnel' ? '"tunnel"' : '--tunnel'} takes ${TUNNELS.join(' or ')}, not "${tunnel}".`);
	}
	if (tunnel !== undefined && !['start', 'pair', 'tunnel'].includes(command)) {
		throw new Error(`--tunnel goes with start, pair or tunnel, not ${command}.`);
	}
	if (tunnel === 'cloudflare' && values.ssh !== undefined) {
		throw new Error('--ssh is for an SSH tunnel; leave it out with a Cloudflare tunnel.');
	}
	if ((values['ssh-port'] !== undefined || values['ssh-url'] !== undefined) && tunnel !== 'ssh') {
		throw new Error('--ssh-port and --ssh-url go with an SSH tunnel (--ssh <server>).');
	}
	if (values['ssh-url'] !== undefined && !/^https?:\/\/[^\s/]+/.test(values['ssh-url'])) {
		throw new Error(`--ssh-url takes an http or https address, not "${values['ssh-url']}".`);
	}
	// Without --ssh the server uses the SSH tunnel it has saved (the one made in Add a Device or last time).
	const ssh = values.ssh === undefined ? undefined : {
		target: values.ssh.trim(),
		remotePort: values['ssh-port'] === undefined ? DEFAULT_SSH_PORT : portNumber('--ssh-port', values['ssh-port']),
		...(values['ssh-url'] ? { publicUrl: values['ssh-url'].replace(/\/+$/, '') } : {}),
	};
	if (values.channel !== undefined && !CHANNELS.includes(values.channel)) {
		throw new Error(`--channel takes ${CHANNELS.join(', ')}, not "${values.channel}".`);
	}
	if (values.log !== undefined && !LOG_LEVELS.includes(values.log)) {
		throw new Error(`--log takes ${LOG_LEVELS.join(', ')}, not "${values.log}".`);
	}
	if (values.release !== undefined && values.release !== 'latest' && !/^v?\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/.test(values.release)) {
		throw new Error(`--release takes a Volt version (0.0.8) or "latest", not "${values.release}".`);
	}
	if (values.app && (values.download || values.release)) {
		throw new Error('--app runs a build you already have; leave out --download and --release.');
	}
	return {
		...defaults(),
		command,
		action,
		target,
		port,
		host,
		tunnel,
		ssh,
		open: !values['no-open'],
		detach: !!values.detach,
		profile: values.profile,
		app: values.app,
		download: !!values.download,
		release: values.release?.replace(/^v/, ''),
		channel: values.channel,
		log: values.log,
		verbose: !!values.verbose,
		version: !!values.version,
		help: !!values.help,
		feed: values.feed,
	};
}

function portNumber(option, value) {
	const port = Number(value);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(`${option} takes a port number (1-65535), not "${value}".`);
	}
	return port;
}

function defaults() {
	return { command: 'start', open: true, detach: false, download: false, verbose: false, help: false, version: false };
}
