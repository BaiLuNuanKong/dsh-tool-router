function firstSentence(description) {
  const text = description?.replace(/\s+/gu, ' ').trim() || '无描述';
  const end = text.search(/[。！？!?]|\.(?=\s|$)/u);
  return Array.from(end < 0 ? text : text.slice(0, end + 1));
}

export function summarizeEntries(entries, { maxChars = 80, budget = 4096 } = {}) {
  const descriptions = entries.map(entry => firstSentence(entry.description));
  const size = cap => descriptions.reduce((total, chars) => total + Math.min(chars.length, cap), 0);
  const longest = descriptions.reduce((n, chars) => Math.max(n, chars.length), 0);
  let high = Math.min(longest, Math.max(0, Math.floor(maxChars)));
  let cap = Math.min(high, 16);
  while (cap < high) {
    const mid = Math.ceil((cap + high) / 2);
    if (size(mid) <= budget) cap = mid;
    else high = mid - 1;
  }

  return {
    entries: entries.map((entry, index) => {
      const chars = descriptions[index];
      const description = chars.length <= cap ? chars.join('')
        : cap === 0 ? '' : chars.slice(0, cap - 1).join('') + '…';
      return { ...entry, description };
    }),
    overBudget: size(cap) > budget
  };
}
