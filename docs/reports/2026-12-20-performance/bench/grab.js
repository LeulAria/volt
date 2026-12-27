(async () => {
	const OUT = location.href.replace(/vs\/code\/.*$/, 'vs/');
	if (!globalThis.__vtk) {
		const { InstantiationService } = await import(OUT + 'platform/instantiation/common/instantiationService.js');
		const original = InstantiationService.prototype.invokeFunction;
		await new Promise(resolve => {
			InstantiationService.prototype.invokeFunction = function (...args) { if (!globalThis.__vtkInst) { globalThis.__vtkInst = this; resolve(); } return original.apply(this, args); };
			setTimeout(resolve, 8000);
		});
		InstantiationService.prototype.invokeFunction = original;
		const inst = globalThis.__vtkInst;
		if (!inst) { return 'no instantiation service seen yet'; }
		const { ICommandService } = await import(OUT + 'platform/commands/common/commands.js');
		const { IAgentTicketService } = await import(OUT + 'workbench/contrib/voltAgent/browser/tickets/agentTicketService.js');
		const { IVoltSessionContextService } = await import(OUT + 'workbench/services/voltRuntime/common/sessionContext.js');
		const { IAgentHistoryService } = await import(OUT + 'workbench/services/voltRuntime/common/history/agentHistory.js');
		const { URI } = await import(OUT + 'base/common/uri.js');
		globalThis.__vtk = inst.invokeFunction(a => ({ commands: a.get(ICommandService), tickets: a.get(IAgentTicketService), ctx: a.get(IVoltSessionContextService), history: a.get(IAgentHistoryService), URI }));
	}
	const t = globalThis.__vtk;
	return JSON.stringify({ projects: t.ctx.projects.map(p => p.displayName + ' ' + p.root.fsPath), chats: t.history.list({}).length });
})()
