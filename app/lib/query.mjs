import {words,normalizePhrase} from './lexical.mjs';
export function parseQuery(query, mode='strict') {
  const max=mode==='question'?512:200;
  if (typeof query !== 'string' || query.length < 2 || query.length > max)
    throw new Error(`Query must contain 2–${max} characters`);
  const terms = [...new Set(words(query))];
  if (!terms.length) throw new Error('Query must contain words or numbers');
  const phrases = [...query.matchAll(/"([^"\n]+)"/g)].map(m => normalizePhrase(m[1])).filter(Boolean);
  return {terms, phrases, phrase: normalizePhrase(query)};
}

