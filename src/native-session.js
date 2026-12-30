function joinWords(words) {
  let text = '';
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (word.text === '\n' || word.text === '\n\n') {
      text += word.text;
      continue;
    }
    if (index > 0 && !word.join) text += ' ';
    text += word.text;
  }
  return text.replace(/^\s+|\s+$/g, '');
}

export function wordsText(words = []) {
  return joinWords(words);
}

/** Pure host/client reducer for the event objects emitted by TinyASR v10. */
export class NativeTranscript {
  constructor(language) {
    this.language = language;
    this.committed = [];
    this.open = [];
    this.tail = [];
    this.eou = undefined;
  }

  apply(events) {
    for (const event of events) {
      if (event.type === 'commit') {
        this.committed.push(...(event.words ?? []));
        this.open = [];
        this.tail = [];
      } else if (event.type === 'replace') {
        this.committed = [...(event.words ?? [])];
        this.open = [];
        this.tail = [];
      } else if (event.type === 'partial') {
        this.open = [...(event.open ?? [])];
        this.tail = [...(event.tail ?? [])];
      } else if (event.type === 'eou') {
        this.eou = event;
      }
    }
    return this;
  }

  text() {
    return joinWords([...this.committed, ...this.open, ...this.tail]);
  }

  reset(language = this.language) {
    this.language = language;
    this.committed = [];
    this.open = [];
    this.tail = [];
    this.eou = undefined;
  }

  snapshot() {
    return structuredClone({
      language: this.language,
      committed: this.committed,
      open: this.open,
      tail: this.tail,
      eou: this.eou,
      text: this.text(),
    });
  }
}
