import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const DEFAULT_ERROR = 'Unable to read skill router settings.';
const SAVE_ERROR = 'Unable to save skill router settings.';

export function defaultSkillSettings() {
  return { enabled: true, maxChars: 80, budget: 4096, pinnedSkills: [] };
}

export function normalizeSkillSettings(value = {}) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('技能路由设置无效');
  const { enabled, maxChars, budget } = { ...defaultSkillSettings(), ...value };
  if (typeof enabled !== 'boolean') throw new TypeError('技能路由开关无效');
  if (![maxChars, budget].every(n => Number.isSafeInteger(n) && n > 0)) throw new RangeError('摘要上限和总预算须为正安全整数');
  const pinnedSkills = [];
  const seen = new Set();
  for (const item of Array.isArray(value?.pinnedSkills) ? value.pinnedSkills : []) {
    if (typeof item !== 'string') continue;
    const name = item.trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    pinnedSkills.push(name);
  }
  return {
    enabled, maxChars, budget,
    pinnedSkills
  };
}

function cloneSettings(value) {
  return {
    ...value,
    pinnedSkills: [...value.pinnedSkills]
  };
}

function makeError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export class SkillConfigStore {
  #filePath;
  #state;
  #error = null;
  #queue = Promise.resolve();

  constructor(profileDir) {
    this.#filePath = join(profileDir, 'storages', 'skill-router', 'settings.json');
    this.#state = { revision: 0, settings: defaultSkillSettings() };
    try {
      const parsed = JSON.parse(readFileSync(this.#filePath, 'utf8'));
      if (!Number.isInteger(parsed?.revision) || parsed.revision < 0 || !parsed?.settings || typeof parsed.settings !== 'object') {
        throw new Error('Invalid skill router settings file.');
      }
      this.#state = {
        revision: parsed.revision,
        settings: normalizeSkillSettings(parsed.settings)
      };
    } catch (error) {
      if (error?.code !== 'ENOENT') this.#error = DEFAULT_ERROR;
    }
  }

  get revision() {
    return this.#state.revision;
  }

  get settings() {
    return cloneSettings(this.#state.settings);
  }

  get error() {
    return this.#error;
  }

  get() {
    return {
      revision: this.#state.revision,
      settings: cloneSettings(this.#state.settings)
    };
  }

  replace(settings, expectedRevision) {
    const operation = this.#queue.then(() => this.#replace(settings, expectedRevision));
    this.#queue = operation.catch(() => {});
    return operation;
  }

  async #replace(settings, expectedRevision) {
    if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
      throw makeError('Expected a valid skill router settings revision.', 'INVALID_REVISION');
    }
    if (expectedRevision !== this.#state.revision) {
      throw makeError('Skill router settings changed; reload before saving.', 'REVISION_CONFLICT');
    }

    const next = {
      revision: this.#state.revision + 1,
      settings: normalizeSkillSettings(settings)
    };
    const temporaryPath = `${this.#filePath}.${process.pid}.${randomUUID()}.tmp`;
    let handle;
    try {
      await mkdir(dirname(this.#filePath), { recursive: true });
      handle = await open(temporaryPath, 'wx', 0o600);
      await handle.writeFile(`${JSON.stringify(next)}\n`, 'utf8');
      await handle.sync();
      await handle.close();
      handle = undefined;
      await rename(temporaryPath, this.#filePath);
    } catch {
      await handle?.close().catch(() => {});
      await rm(temporaryPath, { force: true }).catch(() => {});
      this.#error = SAVE_ERROR;
      throw makeError(SAVE_ERROR, 'PERSIST_FAILED');
    }

    this.#state = next;
    this.#error = null;
    return this.get();
  }
}
