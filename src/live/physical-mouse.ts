import type { Request } from '../api/types.ts';

// Never resume a cancelled action or silently take input back when focus returns.
export class MouseHandoff {
  private mode: 'off' | 'active' | 'suspended' = 'off';
  get status() {
    return this.mode;
  }
  sample(state: unknown) {
    if (this.mode === 'active' && !this.enabled(state)) this.mode = 'suspended';
  }
  private enabled(value: unknown) {
    return (
      !!value &&
      typeof value === 'object' &&
      'physicalMouseActive' in value &&
      value.physicalMouseActive === true
    );
  }
  permits(text: string) {
    return (
      this.mode === 'off' ||
      /^(?:stop|shot|state|get_state|combat (?:state|snapshot)|checkpoint status|observe(?:\s+.*)?|mouse physical (?:status|off))$/i.test(
        text.trim(),
      )
    );
  }
  async change(op: string, bridge: Request) {
    if (!['on', 'off', 'status'].includes(op)) throw Error('Expected mouse physical on|off|status');
    if (op !== 'status') this.mode = 'suspended';
    const result = await bridge('sense physicalmouse ' + op);
    if (
      !result ||
      typeof result !== 'object' ||
      !('physicalMouseActive' in result) ||
      typeof result.physicalMouseActive !== 'boolean' ||
      (op !== 'status' && result.physicalMouseActive !== (op === 'on'))
    )
      throw Error('Physical mouse change not confirmed. Use stop');
    if (op === 'off') this.mode = 'off';
    else if (result.physicalMouseActive) this.mode = 'active';
    else this.sample(result);
    return { physicalMouseActive: result.physicalMouseActive, mode: this.mode };
  }
}
