// Revertgate's engine, compiled to WebAssembly: the same Rust code as the CLI's offline
// scan and the revert gate's verdict. Works in the browser and in Node (for the parity test).
// The module is thrown away and loaded again after a crash, since a Rust panic leaves it unusable.

export class Engine {
  static async load(bytes) {
    const e = new Engine();
    e.bytes = bytes;
    await e.#instantiate();
    return e;
  }

  async #instantiate() {
    const { instance } = await WebAssembly.instantiate(this.bytes, {});
    this.x = instance.exports;
  }

  /** Call one entry point with a string; returns the parsed `{ok}` or `{error}` answer. */
  async #call(fn, text) {
    const input = new TextEncoder().encode(text);
    try {
      const ptr = this.x.rg_alloc(input.length);
      new Uint8Array(this.x.memory.buffer, ptr, input.length).set(input);
      const len = this.x[fn](ptr, input.length);
      // Read through a fresh view: memory may have grown during the call.
      const out = new Uint8Array(this.x.memory.buffer, this.x.rg_out(), len);
      const answer = JSON.parse(new TextDecoder().decode(out));
      this.x.rg_free(ptr, input.length);
      return answer;
    } catch (err) {
      await this.#instantiate();
      return { error: `the engine stopped (${err.message}); it has been restarted` };
    }
  }

  /** Static findings for a unified diff: what `revertgate scan --offline` reports. */
  scan(patch) {
    return this.#call("rg_scan", patch);
  }

  /** The revert gate's verdict for the two test runs the browser made. */
  gate(patch, headPassed, revertedPassed, cmd) {
    const input = JSON.stringify({ patch, head_passed: headPassed, reverted_passed: revertedPassed, cmd });
    return this.#call("rg_gate", input);
  }
}
