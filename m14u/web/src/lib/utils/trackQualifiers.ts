const QUALIFIER_PATTERNS: Array<[string, RegExp]> = [
    ['live', /\blive\b/i],
    ['remix', /\bremix(?:es|ed)?\b/i],
    ['cover', /\bcover(?:ed|s)?\b/i],
    ['instrumental', /\binstrumental\b/i],
    ['sped-up', /\b(?:sped[\s-]*up|speed[\s-]*up|nightcore)\b/i],
    ['reverb', /\b(?:reverb|slowed)\b/i],
    ['karaoke', /\bkaraoke\b/i],
    ['acoustic', /\bacoustic\b/i],
    ['lofi', /\b(?:lo[\s-]*fi|lofi)\b/i],
    ['mashup', /\bmashup\b/i],
    ['8d', /\b8d\b/i],
];

export function extractQualifiers(...fields: string[]): Set<string> {
    const normalized = fields.map(field => field.normalize('NFKC').toLowerCase());
    const found = new Set<string>();
    for (const [label, pattern] of QUALIFIER_PATTERNS) {
        if (normalized.some(field => pattern.test(field))) found.add(label);
    }
    return found;
}

export function sameQualifierSet(a: Set<string>, b: Set<string>): boolean {
    if (a.size !== b.size) return false;
    for (const item of a) {
        if (!b.has(item)) return false;
    }
    return true;
}
