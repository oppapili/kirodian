export type ACPLogicalMethod =
  | 'initialize'
  | 'newSession'
  | 'forkSession'
  | 'listSessions'
  | 'deleteSession'
  | 'loadSession'
  | 'prompt'
  | 'cancel'
  | 'setConfigOption'
  | 'setModel'
  | 'setMode';


export const ACP_METHOD_NAMES = {
  cancel: 'session/cancel',
  deleteSession: 'session/delete',
  forkSession: 'session/fork',
  initialize: 'initialize',
  listSessions: 'session/list',
  loadSession: 'session/load',
  newSession: 'session/new',
  prompt: 'session/prompt',
  setConfigOption: 'session/set_config_option',
  setModel: 'session/set_model',
  setMode: 'session/set_mode',
} as const satisfies Record<ACPLogicalMethod, string>;

export const ACP_SERVER_NOTIFICATION_METHODS = {
  sessionUpdate: 'session/update',
} as const;

export const ACP_SERVER_REQUEST_METHODS = {
  requestPermission: 'session/request_permission',
} as const;
