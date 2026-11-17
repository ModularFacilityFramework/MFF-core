'use strict';
// Line-based prompting that also works when stdin is a pipe (readline.question loses lines that
// arrive before the next question is asked). Used by the interview and the admin-user step.

const readline = require('readline');

class EndOfInput extends Error {}

class Prompter {
    constructor({ input = process.stdin, output = process.stdout } = {}) {
        this.output = output;
        this.tty = Boolean(input.isTTY && output.isTTY);
        this.rl = readline.createInterface({ input, output, terminal: this.tty });
        this.queue = [];
        this.waiters = [];
        this.closed = false;
        this.muted = false;
        this.rl.on('line', (line) => {
            if (this.waiters.length) this.waiters.shift()(line);
            else this.queue.push(line);
        });
        this.rl.on('close', () => {
            this.closed = true;
            for (const w of this.waiters.splice(0)) w(null);
        });
        const original = this.rl._writeToOutput ? this.rl._writeToOutput.bind(this.rl) : (s) => output.write(s);
        this.rl._writeToOutput = (s) => { if (!this.muted) original(s); };
    }

    _next() {
        if (this.queue.length) return Promise.resolve(this.queue.shift());
        if (this.closed) return Promise.resolve(null);
        return new Promise((resolve) => this.waiters.push(resolve));
    }

    say(text = '') {
        this.output.write(`${text}\n`);
    }

    async ask(promptText) {
        this.rl.setPrompt(promptText);
        this.rl.prompt();
        const line = await this._next();
        if (line === null) throw new EndOfInput('Input ended before every question was answered.');
        if (!this.tty) this.output.write(`${line}\n`);
        return line;
    }

    async askSecret(promptText) {
        // Print the label first (readline redraws the line when it prompts, which used to wipe a label written
        // beforehand), and only then stop echoing what is typed.
        this.rl.setPrompt(promptText);
        this.rl.prompt();
        this.muted = true;
        let line;
        try {
            line = await this._next();
        } finally {
            this.muted = false;
        }
        this.output.write('\n');
        if (line === null) throw new EndOfInput('Input ended before every question was answered.');
        return line;
    }

    close() {
        this.rl.close();
    }
}

function wrap(text, indent = 4, width = 78) {
    const pad = ' '.repeat(indent);
    const out = [];
    for (const paragraph of String(text).split('\n')) {
        let line = '';
        for (const word of paragraph.split(/\s+/).filter(Boolean)) {
            if ((pad + line + ' ' + word).length > width && line) {
                out.push(pad + line);
                line = word;
            } else {
                line = line ? `${line} ${word}` : word;
            }
        }
        out.push(pad + line);
    }
    return out.join('\n');
}

module.exports = { Prompter, EndOfInput, wrap };
