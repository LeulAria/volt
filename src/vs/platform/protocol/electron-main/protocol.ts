/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '../../../base/common/lifecycle.js';
import { URI } from '../../../base/common/uri.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { NodeRemoteResourceResponse } from '../../remote/common/electronRemoteResources.js';

export const IProtocolMainService = createDecorator<IProtocolMainService>('protocolMainService');

export interface IIPCObjectUrl<T> extends IDisposable {

	/**
	 * A `URI` that a renderer can use to retrieve the
	 * object via `ipcRenderer.invoke(resource.toString())`
	 */
	resource: URI;

	/**
	 * Allows to update the value of the object after it
	 * has been created.
	 *
	 * @param obj the object to make accessible to the
	 * renderer.
	 */
	update(obj: T): void;
}

export interface IProtocolMainService {

	readonly _serviceBrand: undefined;

	/**
	 * Allows to make an object accessible to a renderer
	 * via `ipcRenderer.invoke(resource.toString())`.
	 *
	 * `onWillRead` runs on each renderer fetch, before the object is returned.
	 * It receives the object that will be sent, which may not be the last
	 * object associated with the window yet.
	 *
	 * `existingChannel` reuses a channel a page was given before the object
	 * existed (Volt's launch window); its calls wait for the first `update`.
	 */
	createIPCObjectUrl<T>(onWillRead?: (obj: T | undefined) => Promise<void>, existingChannel?: string): IIPCObjectUrl<T>;

	/**
	 * Adds a path as root to the list of allowed
	 * resources for file access.
	 *
	 * @param root the path to allow for file access
	 */
	addValidFileRoot(root: string): IDisposable;

	/**
	 * Registers the protocol used to load resources from a remote file system.
	 */
	registerManagedRemoteResourceProtocol(requestRemoteResource: (url: URI) => Promise<NodeRemoteResourceResponse>): void;

	/**
	 * Reads a resource through the handler registered with {@link registerManagedRemoteResourceProtocol}
	 * without going through the protocol, which only serves requests from trusted frames.
	 * Callers must authorize the request themselves.
	 */
	requestManagedRemoteResource(url: URI): Promise<GlobalResponse>;
}
