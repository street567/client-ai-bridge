import pkg from '../../package.json' with { type: 'json' }
/** 이 플러그인(맥 쪽)의 버전 — package.json 에서 정적으로 가져온다 */
export const PLUGIN_VERSION: string = pkg.version
export const PLUGIN_AGENT_ID = 'client-ai-bridge'
