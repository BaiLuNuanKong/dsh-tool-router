import { isAbsolute, relative, sep } from 'node:path';

// Pass null for an incomplete scan. Paths identify files, never skill names.
export async function detectSkillHub(skills, { realpath, routerRoot, onUnknown } = {}) {
  if (!Array.isArray(skills)) return 'unknown';
  try {
    const candidates = skills.filter(skill => !skill?.disableModelInvocation);
    if (!candidates.length) return 'absent';
    const root = isAbsolute(routerRoot) ? await realpath(routerRoot) : undefined;
    if (!root || !isAbsolute(root)) {
      onUnknown?.(undefined, 'routerRoot');
      return 'unknown';
    }
    let uncertain = false;
    for (const skill of candidates) {
      try {
        if (!isAbsolute(skill.path)) { onUnknown?.(skill, 'unresolved'); return 'unknown'; }
        const file = await realpath(skill.path);
        if (!isAbsolute(file)) { onUnknown?.(skill, 'unresolved'); return 'unknown'; }
        const path = relative(root, file);
        if (isAbsolute(path)) continue;
        const parts = path.split(sep);
        if (parts[0] === '..') continue;
        if (parts.length === 2 && /^[a-f0-9]{12}$/i.test(parts[0]) && parts[1] === 'SKILL.md') return 'active';
        if (parts.length === 3 && /^[a-f0-9]{12}-slash$/i.test(parts[0]) && parts[2] === 'SKILL.md') continue;
        onUnknown?.(skill, 'layout');
        uncertain = true;
      } catch {
        onUnknown?.(skill, 'unresolved');
        uncertain = true;
      }
    }
    return uncertain ? 'unknown' : 'absent';
  } catch {
    onUnknown?.(undefined, 'routerRoot');
    return 'unknown';
  }
}

// The caller supplies all candidate Magpie instances, including disconnected
// or unverified ones. Each tools Map links visible definitions to original
// server tool names. Never infer ownership from a rendered name or prefix.
export function detectToolHub(definitions, evidence) {
  try {
    if (!Array.isArray(definitions) || !Array.isArray(evidence?.instances)) return 'unknown';
    const visible = new Set(definitions.filter(item => item && typeof item === 'object'));
    for (const instance of evidence.instances) {
      if (instance.trusted !== true || instance.connected !== true || !(instance.tools instanceof Map)) continue;
      const names = new Set();
      for (const [definition, name] of instance.tools) {
        if (!visible.has(definition)) continue;
        if (instance.registers != null && instance.registers(definition) !== true) continue;
        names.add(name);
      }
      if (names.has('find_tools') && names.has('call_tool')) return 'active';
    }
    return evidence.complete === true && !evidence.instances.length ? 'absent' : 'unknown';
  } catch {
    return 'unknown';
  }
}
