const tones = {
  neutral: { strength: 0.5, pace: 1 },
  warm: { strength: 0.53, pace: 0.95 },
  excited: { strength: 0.84, pace: 1.08 },
  tense: { strength: 0.72, pace: 0.94 },
  somber: { strength: 0.42, pace: 0.88 },
  gentle: { strength: 0.35, pace: 0.93 }
};

function wordCount(text) {
  return (text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) || []).length;
}

function parsePassage(source) {
  if (typeof source !== 'string' || source.length > 24_000) {
    throw new Error('Keep each passage under 24,000 characters.');
  }

  const pieces = [];
  const stack = [];
  let cursor = 0;

  function addText(raw) {
    const text = raw.trim();
    if (!text) return;
    const tone = stack.findLast(item => item.tag === 'tone')?.value || 'neutral';
    const emphasis = stack.some(item => item.tag === 'emphasis');
    const last = pieces.at(-1);
    if (!wordCount(text) && last?.type === 'speech') {
      last.text += text;
      return;
    }
    if (!wordCount(text)) return;
    if (last?.type === 'speech' && last.tone === tone && last.emphasis === emphasis) {
      last.text += ' ' + text;
    } else {
      pieces.push({ type: 'speech', text, tone, emphasis });
    }
  }

  const tags = /\[(\/?)(tone|emphasis|pause)(?:=([^\]\r\n]*))?\]/gi;
  for (const match of source.matchAll(tags)) {
    addText(source.slice(cursor, match.index));
    cursor = match.index + match[0].length;

    const [token, close, rawTag, rawValue] = match;
    const tag = rawTag.toLowerCase();
    const value = rawValue?.trim().toLowerCase();

    if (tag === 'pause') {
      const seconds = Number(value);
      if (close || !value || !/^(?:\d+\.?\d*|\.\d+)$/.test(value) || seconds < 0.05 || seconds > 15) {
        throw new Error('Use a pause between 0.05 and 15 seconds, for example [pause=0.5].');
      }
      pieces.push({ type: 'pause', seconds });
    } else if (close) {
      if (value !== undefined || stack.pop()?.tag !== tag) {
        throw new Error('Check the order of the closing cue ' + token + '.');
      }
    } else {
      if (tag === 'tone' ? !Object.hasOwn(tones, value) : value !== undefined) {
        throw new Error('Unknown delivery cue ' + token + '.');
      }
      stack.push({ tag, value });
    }
  }
  addText(source.slice(cursor));
  if (stack.length) throw new Error('Close [' + stack.at(-1).tag + '] before rendering.');
  return pieces;
}

function parseDialogue(source) {
  if (typeof source !== 'string' || source.length > 24_000) {
    throw new Error('Keep each passage under 24,000 characters.');
  }
  const turns = [];
  let turn;
  for (const [index, line] of source.split(/\r?\n/).entries()) {
    const match = /^\s*(?:speaker\s*([12])\s*:|\[speaker\s*([12])\]\s*:?)\s*(.*)$/i.exec(line);
    if (match) {
      turn = { speaker: Number(match[1] || match[2]), text: match[3] };
      turns.push(turn);
    } else if (turn) {
      turn.text += '\n' + line;
    } else if (line.trim()) {
      throw new Error('Label the first line “Speaker 1:” or “Speaker 2:” (line ' + (index + 1) + ').');
    }
  }

  const result = [];
  let previous;
  for (const { speaker, text } of turns) {
    const pieces = parsePassage(text).map(piece => piece.type === 'speech' ? { ...piece, speaker } : piece);
    if (!pieces.length) continue;
    const hasSpeech = pieces.some(piece => piece.type === 'speech');
    if (hasSpeech && previous && previous !== speaker && result.at(-1)?.type !== 'pause' && pieces[0].type !== 'pause') {
      result.push({ type: 'pause', seconds: 0.28 });
    }
    result.push(...pieces);
    if (hasSpeech) previous = speaker;
  }
  return result;
}

function speedFor(piece) {
  return tones[piece.tone].pace * (piece.emphasis ? 0.86 : 1);
}

function estimatePassage(pieces, { speed, wpm }) {
  let seconds = 0;
  let words = 0;
  let pauses = 0;
  for (const piece of pieces) {
    if (piece.type === 'pause') {
      pauses += piece.seconds;
    } else {
      const count = wordCount(piece.text);
      words += count;
      seconds += count * 60 / (wpm * speed * speedFor(piece));
    }
  }
  return { seconds: seconds + pauses, words, pauses };
}

function splitSpeech(text, maxLength = 225) {
  const chunks = [];
  let rest = text.trim();
  while (rest.length > maxLength) {
    const head = rest.slice(0, maxLength + 1);
    const stop = [...head.matchAll(/[.!?;:]["”']?(?=\s)/g)].at(-1);
    const space = head.search(/\s+\S*$/);
    const cut = stop && stop.index > maxLength / 3 ? stop.index + stop[0].length : space > 0 ? space : maxLength;
    chunks.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function renderPlan(pieces) {
  return pieces.flatMap(piece => {
    if (piece.type === 'pause') return [piece];
    return splitSpeech(piece.text).map(text => ({
      type: 'speech',
      text,
      ...(piece.speaker ? { speaker: piece.speaker } : {}),
      pace: speedFor(piece),
      expression: Math.min(0.98, tones[piece.tone].strength + (piece.emphasis ? 0.23 : 0))
    }));
  });
}

module.exports = { tones, parsePassage, parseDialogue, estimatePassage, renderPlan };
