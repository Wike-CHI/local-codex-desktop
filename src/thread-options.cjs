'use strict';
const {validateSavedAdditionalDirectories}=require('./sdk-settings.cjs');

function threadOptions(settings) {
  return {
    model: settings.model,
    workingDirectory: settings.workspace,
    skipGitRepoCheck: settings.skipGitRepoCheck !== false,
    ...(settings.threadSource ? {threadSource:settings.threadSource} : {}),
    additionalDirectories: validateSavedAdditionalDirectories(settings.additionalDirectories ?? []),
    sandboxMode: settings.sandbox,
    approvalPolicy: 'never',
    networkAccessEnabled: settings.sandbox === 'danger-full-access' || (settings.sandbox === 'workspace-write' && settings.workspaceNetworkAccess === true),
    webSearchMode: settings.webSearchMode || 'disabled',
    ...(settings.modelReasoningEffort ? {modelReasoningEffort: settings.modelReasoningEffort} : {}),
  };
}

module.exports = {threadOptions};
