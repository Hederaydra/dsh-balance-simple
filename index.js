/**
 * Host half of 余额插件简约版.
 *
 * The Host owns the authenticated DeepSeek account service; the Client half
 * reads the safe `account.getBalance` Remote directly and renders the badge in
 * the Session header. No Host-side state or credentials are needed here.
 */
export function apply() {}
