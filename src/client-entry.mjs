import React from 'react';
import * as components from '@deepseek-ai/dsh-client-ui-primitives';
import { createManagementPage } from './management-page.mjs';
import { TYPERT_REMOTE } from './remote-schema.mjs';
import { createManagementApi } from './client-api.mjs';
import { createSkillManagementApi } from './skill-client-api.mjs';

export const inject = ['slots', 'remote'];
export async function apply(ctx) {
  const unmount = await ctx.remote.$mount(TYPERT_REMOTE);
  const ui = ctx.inject(['slots', 'remote.toolRouter', 'remote.skillRouter'], child => {
    const toolApi = createManagementApi(child.remote);
    const skillApi = createSkillManagementApi(child.remote);
    const Page = createManagementPage(React, components, toolApi, skillApi);
    child.slots.inject('plugins.bundle.config', () => child.slots.register({
      name: 'plugins.bundle.config', key: 'dsh-tool-router', id: 'dsh-tool-router',
    }, Page));
    child.slots.inject('settings.section', () => child.slots.register({
      name: 'settings.section', id: 'dsh-tool-router', order: 16, label: '工具与技能路由',
    }, Page));
  });
  try {
    await ui;
  } catch (error) {
    await ui.dispose();
    await unmount();
    throw error;
  }
  return async () => {
    await ui.dispose();
    await unmount();
  };
}
