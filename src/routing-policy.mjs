function decide(enabled, conflict, native, hub, fallback) {
  if (!enabled) return ['native', 'disabled'];
  if (conflict) return ['native', 'conflict'];
  if (!native) return ['native', 'ptc'];
  if (hub === 'active') return ['magpie', 'magpie'];
  if (hub === 'absent') return [fallback, 'absent'];
  return ['native', 'unknown'];
}

export function decideRoutes({ skillHub, toolHub, skillsEnabled, toolsEnabled, native, skillConflict, toolConflict }) {
  const [skills, skillReason] = decide(skillsEnabled, skillConflict, true, skillHub, 'compact');
  // Hub evidence describes MCP only. It does not decide visibility of unrelated tools.
  const tools = toolsEnabled && native && !toolConflict ? 'local' : 'native';
  const toolReason = !toolsEnabled ? 'disabled' : toolConflict ? 'conflict' : !native ? 'ptc'
    : toolHub === 'active' ? 'magpie' : toolHub === 'absent' ? 'absent' : 'coexist';
  return { skills, tools, skillReason, toolReason };
}
