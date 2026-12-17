/**
 * The desktop profile's Feishu plugin registers a required `feishu:cli`
 * runtime context through cli-accounts. That line is useful to sessions that
 * can call lark-cli, but it is noise for a writing session.
 *
 * A scoped context with the same name shadows the global entry, so this
 * preset-scope plugin registers an empty `feishu:cli` context. `required`
 * keeps the shadow alive while the persona suppresses optional context;
 * empty text contributes nothing to the snapshot.
 */
export const name = 'writing-preset-mute-feishu-cli';

export const inject = ['systemPrompt'];

export function apply(ctx) {
  ctx.systemPrompt.context({
    name: 'feishu:cli',
    order: ctx.systemPrompt.getContextOrder('PLUGIN_CLIS'),
    required: true,
    interpolate: false,
    text: '',
  });
}
