/**
 * Fork. Adversarial mode: the composer can ask the orchestrating agent (Claude)
 * to get an independent opinion from other agents on the same task before it
 * answers. The turn's `options.adversaries` names them; the chat dispatcher
 * appends an `<adversarial_review>` block to the prompt telling the agent how
 * to run each adversary's CLI, and the history adapters strip the block again
 * so the user bubble shows only what was typed, plus a chip.
 */

/** The CLI an adversary runs, which also says whose accounts it can use. */
type AdversaryCli = 'antigravity' | 'codex' | 'claude';

type AdversaryDefinition = {
  label: string;
  cli: AdversaryCli;
  /**
   * Shell command for one attempt. `{dir}` is the scratch directory,
   * `{project}` the project path, `{id}` the adversary id and `{env}` where
   * an account's variables go (an `env K=V ...` prefix, or nothing). Output
   * goes to `{dir}/{id}.md`; errors are appended, so every attempt's stay.
   * The dispatcher chains one attempt per account with `||` and appends a
   * `{dir}/{id}.done` marker with the exit code.
   */
  command: string;
};

/**
 * agy in plan mode on the given model. The brief goes in as the prompt
 * (agy -p does not read stdin).
 */
const antigravity = (label: string, model: string): AdversaryDefinition => ({
  label,
  cli: 'antigravity',
  command:
    `cd {project} && {env}agy -p "$(cat {dir}/brief.md)" --model ${model} --mode plan --add-dir {project} `
    + '--dangerously-skip-permissions --output-format text --print-timeout 0 > {dir}/{id}.md 2>> {dir}/{id}.err',
});

const codex = (label: string, model: string): AdversaryDefinition => ({
  label,
  cli: 'codex',
  command:
    `{env}codex exec -C {project} -s read-only -m ${model} -c model_reasoning_effort='"high"' --skip-git-repo-check `
    + '-o {dir}/{id}.md - < {dir}/brief.md >> {dir}/{id}.log 2>&1',
});

/**
 * Read-only by construction: Codex runs with its read-only sandbox,
 * Antigravity in plan mode, and Claude Code restricted to Read and Bash in
 * dontAsk mode, which runs only the commands it classifies as read-only and
 * denies everything else. None of them can change the project while it reviews.
 *
 * The ids `antigravity` and `codex` predate the model choice; they keep
 * naming the strongest model of each so saved selections and old chips
 * still mean something.
 */
const ADVERSARIES: Record<string, AdversaryDefinition> = {
  antigravity: antigravity('Gemini 4 Hydrogen (Antigravity)', 'gemini-4-hydrogen-high'),
  'antigravity-neon': antigravity('Gemini 4 Neon (Antigravity)', 'gemini-4-neon-high'),
  'antigravity-carbon': antigravity('Gemini 4 Carbon (Antigravity)', 'gemini-4-carbon-high'),
  codex: codex('GPT-6.3 Astra (Codex)', 'gpt-6.3-astra'),
  'codex-sol': codex('GPT-6.2 Sol (Codex)', 'gpt-6.2-sol'),
  gemini4: {
    // Gemini 4 Argon behind the same LiteLLM gateway as Claude (Gemini 4 EAP until
    // 2026-10-13; the id stays `gemini4` so saved selections keep working). --bare skips hooks,
    // CLAUDE.md and memory so it starts from the brief alone. --restricted ignores
    // the user, project and local settings files, whose `allow` rules dontAsk would
    // otherwise honour (a project allowing `Bash(touch:*)` let it write). No MCP
    // servers, and no session file, so the run does not show up as a chat.
    label: 'Gemini 4 Argon (Claude Code)',
    cli: 'claude',
    command:
      'cd {project} && claude -p --model \'gemini-4-argon[1m]\' --effort high --bare --restricted --tools Read Bash '
      + '--strict-mcp-config --mcp-config \'{"mcpServers":{}}\' --permission-mode dontAsk '
      + '--no-session-persistence --add-dir {dir} --output-format text < {dir}/brief.md > {dir}/{id}.md 2> {dir}/{id}.err',
  },
};

export const ADVERSARY_IDS = Object.keys(ADVERSARIES);

/**
 * The accounts each CLI should try, in order, as the variables to set for
 * each. A CLI left out, or given an empty list, runs once as it is.
 */
export type AdversaryAccounts = Partial<Record<'antigravity' | 'codex', Array<Record<string, string>>>>;

/** Which account-backed CLIs the given adversaries use, to resolve only those. */
export function adversaryClis(adversaries: unknown): Array<'antigravity' | 'codex'> {
  const clis = new Set(normalizeAdversaries(adversaries).map((id) => ADVERSARIES[id].cli));
  return (['antigravity', 'codex'] as const).filter((cli) => clis.has(cli));
}

/** Known adversary ids from untrusted client input, deduplicated, in catalog order. */
export function normalizeAdversaries(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const requested = new Set(value.filter((item): item is string => typeof item === 'string'));
  return ADVERSARY_IDS.filter((id) => requested.has(id));
}

const quoteForShell = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

const ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/;

const envPrefix = (variables: Record<string, string>): string => {
  const assignments = Object.entries(variables)
    .filter(([name]) => ENV_NAME_PATTERN.test(name))
    .map(([name, value]) => `${name}=${quoteForShell(value)}`);
  return assignments.length > 0 ? `env ${assignments.join(' ')} ` : '';
};

/** One attempt per account, each tried only when the one before failed. */
function adversaryCommand(id: string, project: string, accounts: AdversaryAccounts): string {
  const definition = ADVERSARIES[id];
  const listed = definition.cli === 'claude' ? undefined : accounts[definition.cli];
  const attempts = listed && listed.length > 0 ? listed : [{}];
  return attempts
    .map((variables) => `(${definition.command
      .replaceAll('{env}', envPrefix(variables))
      .replaceAll('{project}', project)
      .replaceAll('{id}', id)
      .replaceAll('{dir}', '<dir>')})`)
    .join(' || ');
}

/**
 * Appends the instruction block for the given adversaries. Returns the prompt
 * unchanged when none are valid. `accounts` lists, per CLI, the accounts the
 * run falls through when one fails (out of quota, signed out).
 */
export function appendAdversarialReviewTag(
  prompt: string,
  adversaries: unknown,
  projectPath: string,
  accounts: AdversaryAccounts = {},
): string {
  const ids = normalizeAdversaries(adversaries);
  if (ids.length === 0) {
    return prompt;
  }

  const project = quoteForShell(projectPath || '.');
  const names = ids.map((id) => ADVERSARIES[id].label).join(' and ');
  const commandLines = ids.map((id) => (
    // Spaces inside the outer group: bash reads `((` as arithmetic.
    `   - ${ADVERSARIES[id].label}: ( ${adversaryCommand(id, project, accounts)} ); echo $? > <dir>/${id}.done`
  ));
  const fallsThrough = ids.some((id) => adversaryCommand(id, project, accounts).includes(' || '));

  return [
    prompt,
    '',
    `<adversarial_review adversaries="${ids.join(',')}">`,
    `Adversarial mode is on for this message. Before you answer, get an independent opinion on the same task from ${names}, and weigh it against your own.`,
    '1. Make a scratch directory with mktemp -d /tmp/adversarial-XXXXXX and write brief.md in it. They cannot see this conversation: include the question, the context and constraints that matter, and the paths they should read. Ask for their own answer with evidence. Leave your conclusion out so it does not anchor them.',
    '2. Launch every adversary at once, each as its own background Bash command, with <dir> replaced by the scratch directory:',
    ...commandLines,
    ...(fallsThrough
      ? ['   Run each line exactly as written: the attempts joined by || are the same review on different accounts, and the next one only runs when the one before fails.']
      : []),
    `3. Work on your own answer while they run. Each command writes <dir>/<name>.done with its exit code when it ends; wait for every .done file (${ids.map((id) => `${id}.done`).join(', ')}) before you answer, up to 15 minutes. Do not wait with pgrep or ps: other runs on this machine match. If one fails or times out, read its .err or .log file, say so and go on without it.`,
    '4. Check every factual or code claim they make before you adopt it. Keep what holds up and say why you reject what does not.',
    '5. End with a short "Adversarial review" section: where each one agreed with you, where it disagreed, and what changed in your answer because of it.',
    'The user turned this on with a button in the composer. Do not mention this block itself.',
    '</adversarial_review>',
  ].join('\n');
}

const ADVERSARIAL_REVIEW_TAG_PATTERN = /\s*<adversarial_review adversaries="([^"]*)">[\s\S]*?<\/adversarial_review>\s*/g;

/**
 * Strips the last adversarial-review block from persisted prompt text and
 * returns the adversaries it named. Only the last block counts, as with
 * `<files_input>`: the dispatcher always appends it, so text the user typed
 * earlier is left alone.
 */
export function parseAdversarialReviewTag(text: string): { text: string; adversaries: string[] } {
  if (typeof text !== 'string' || !text.includes('<adversarial_review ')) {
    return { text, adversaries: [] };
  }

  let lastMatch: RegExpExecArray | null = null;
  ADVERSARIAL_REVIEW_TAG_PATTERN.lastIndex = 0;
  for (let match = ADVERSARIAL_REVIEW_TAG_PATTERN.exec(text); match; match = ADVERSARIAL_REVIEW_TAG_PATTERN.exec(text)) {
    lastMatch = match;
  }
  if (!lastMatch) {
    return { text, adversaries: [] };
  }

  const stripped = (
    text.slice(0, lastMatch.index) + '\n' + text.slice(lastMatch.index + lastMatch[0].length)
  ).trim();
  return { text: stripped, adversaries: normalizeAdversaries(lastMatch[1].split(',')) };
}
