import assert from 'node:assert/strict';
import test from 'node:test';
import { NativeTranscript } from '../src/native-session.js';

const word = (text, join = false) => ({ text, join });

test('commit appends final words and replaces the previous partial', () => {
  const transcript = new NativeTranscript('tr');
  transcript.apply([{ type: 'partial', open: [word('hel', true)], tail: [word('lo', true)] }]);
  assert.equal(transcript.text(), 'hello');

  transcript.apply([{ type: 'commit', words: [word('hello')] }]);
  assert.equal(transcript.text(), 'hello');
  assert.deepEqual(transcript.open, []);
  assert.deepEqual(transcript.tail, []);

  transcript.apply([{ type: 'partial', open: [word('world')], tail: [] }]);
  assert.equal(transcript.text(), 'hello world');
  transcript.apply([{ type: 'partial', open: [word('there')], tail: [word('now')] }]);
  assert.equal(transcript.text(), 'hello there now');
  assert.equal(transcript.open.length, 1);
});

test('replace substitutes all committed words at finish', () => {
  const transcript = new NativeTranscript();
  transcript.apply([
    { type: 'commit', words: [word('old'), word('text')] },
    { type: 'partial', open: [word('draft')], tail: [word('tail')] },
    { type: 'replace', words: [word('new'), word('paragraph')] },
  ]);
  assert.deepEqual(transcript.committed.map(item => item.text), ['new', 'paragraph']);
  assert.equal(transcript.text(), 'new paragraph');
  assert.deepEqual(transcript.open, []);
  assert.deepEqual(transcript.tail, []);
});

test('text preserves join flags and paragraph newlines across all segments', () => {
  const transcript = new NativeTranscript();
  transcript.apply([
    {
      type: 'commit',
      words: [word('Hello'), word(',', true), word('world'), word('\n\n', true), word('Next', true), word('line')],
    },
    { type: 'partial', open: [word('open')], tail: [word('tail')] },
  ]);
  assert.equal(transcript.text(), 'Hello, world\n\nNext line open tail');
});

test('eou records metadata without changing text or partial words', () => {
  const transcript = new NativeTranscript();
  transcript.apply([
    { type: 'commit', words: [word('hello')] },
    { type: 'partial', open: [word('world')], tail: [] },
  ]);
  const before = transcript.text();
  const eou = { type: 'eou', at: 3.1, p: 0.93 };
  transcript.apply([eou]);
  assert.equal(transcript.text(), before);
  assert.equal(transcript.eou, eou);
  assert.equal(transcript.open[0].text, 'world');
});

test('reset clears transcript and explicitly changes language', () => {
  const transcript = new NativeTranscript('tr');
  transcript.apply([
    { type: 'commit', words: [word('hello')] },
    { type: 'partial', open: [word('world')], tail: [] },
    { type: 'eou', at: 1, p: 0.5 },
  ]);
  transcript.reset('az');
  assert.equal(transcript.text(), '');
  assert.equal(transcript.language, 'az');
  assert.deepEqual(transcript.snapshot(), {
    language: 'az', committed: [], open: [], tail: [], eou: undefined, text: '',
  });
});

test('partial previews never duplicate committed or legitimate repeated words', () => {
  const transcript = new NativeTranscript();
  transcript.apply([
    { type: 'partial', open: [word('hello')], tail: [] },
    { type: 'commit', words: [word('hello')] },
    { type: 'partial', open: [word('world')], tail: [] },
    { type: 'commit', words: [word('world')] },
    { type: 'commit', words: [word('world')] },
  ]);
  assert.deepEqual(transcript.committed.map(item => item.text), ['hello', 'world', 'world']);
  assert.equal(transcript.text(), 'hello world world');
  const snapshot = transcript.snapshot();
  snapshot.committed[0].text = 'changed';
  assert.equal(transcript.committed[0].text, 'hello');
});
