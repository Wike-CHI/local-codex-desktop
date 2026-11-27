'use strict';

const validWindow = value => Number.isSafeInteger(value) && value >= 4096 && value <= 1048576;

// Only probe local endpoints: generic OpenAI-compatible APIs do not define a
// standard loaded-context endpoint, and credentials must never be forwarded.
async function resolveContext(settings, fetchImpl = fetch) {
  if (validWindow(settings.contextWindow)) return {tokens: settings.contextWindow, source: 'configured'};
  const unknown = {tokens: null, source: 'unknown'};
  let base;
  try {
    base = new URL(settings.baseUrl);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) ||
        !['http:', 'https:'].includes(base.protocol) || base.username || base.password ||
        !['/', '/v1', '/v1/'].includes(base.pathname)) return unknown;
  } catch { return unknown; }
  const request = async pathname => {
    try {
      const url = new URL(base);
      url.pathname = pathname;
      url.search = '';
      url.hash = '';
      const response = await fetchImpl(url, {redirect: 'error', signal: AbortSignal.timeout(5000)});
      return response.ok ? await response.json() : null;
    } catch { return null; }
  };

  const lm = await request('/api/v1/models');
  if (Array.isArray(lm?.models)) {
    for (const item of lm.models) {
      if (!Array.isArray(item?.loaded_instances)) continue;
      for (const instance of item.loaded_instances) {
        const n = instance?.config?.context_length;
        if (instance?.id === settings.model && validWindow(n)) return {tokens: n, source: 'lmstudio'};
      }
    }
  }

  // llama-server /props reports the active model and default per-slot n_ctx;
  // do not use model metadata's advertised maximum or another model's value.
  const props = await request('/props');
  const n = props?.default_generation_settings?.n_ctx;
  if (props?.model_alias === settings.model && validWindow(n)) return {tokens: n, source: 'llama.cpp'};
  return unknown;
}

async function loadedContext(baseUrl, model, fetchImpl = fetch) {
  return (await resolveContext({baseUrl, model}, fetchImpl)).tokens;
}

module.exports = {loadedContext, resolveContext};
