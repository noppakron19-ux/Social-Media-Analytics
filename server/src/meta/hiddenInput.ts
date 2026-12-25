import { stderr, stdin } from 'node:process';

export interface HiddenPromptOptions {
  input?: NodeJS.ReadStream;
  output?: Pick<NodeJS.WriteStream, 'write'>;
}

/**
 * Reads a single line from an interactive TTY with echo disabled.
 * Non-TTY input is rejected so a secret cannot be echoed or inherited from a pipeline.
 */
export function readHiddenLine(promptText: string, options: HiddenPromptOptions = {}): Promise<string> {
  const input = options.input ?? stdin;
  const output = options.output ?? stderr;

  if (!input.isTTY || typeof input.setRawMode !== 'function') {
    return Promise.reject(new Error('HIDDEN_INPUT_REQUIRES_TTY'));
  }

  output.write(promptText);

  return new Promise<string>((resolve, reject) => {
    let value = '';
    let settled = false;

    const cleanup = (): void => {
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      try {
        input.setRawMode(false);
      } catch {
        // Ignore terminal restoration failures.
      }
      try {
        input.pause();
      } catch {
        // Ignore pause failures.
      }
      try {
        output.write('\n');
      } catch {
        // Ignore prompt output failures.
      }
    };

    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(value);
    };

    function onData(chunk: string | Buffer): void {
      const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      for (const character of text) {
        if (character === '\u0003') {
          finish(new Error('HIDDEN_INPUT_CANCELLED'));
          return;
        }
        if (character === '\r' || character === '\n') {
          finish();
          return;
        }
        if (character === '\u007f' || character === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        if (character === '\u001b') continue;
        if (character >= ' ') value += character;
      }
    }

    function onEnd(): void {
      finish(new Error('HIDDEN_INPUT_ENDED'));
    }

    try {
      input.setEncoding('utf8');
      input.setRawMode(true);
      input.on('data', onData);
      input.on('end', onEnd);
      input.resume();
    } catch {
      finish(new Error('HIDDEN_INPUT_RAW_MODE_FAILED'));
      return;
    }
  });
}
