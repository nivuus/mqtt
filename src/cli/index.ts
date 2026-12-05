import { EventSender } from './EventSender';
import { main as migrateDhcpHosts } from './migrateDhcpHosts';

/**
 * One-shot CLI commands. `event` publishes an event; `migrate-dhcp-hosts` is the one-time move of
 * the hand-written DHCP reservations (the .deb ships only the executable, so this is how an
 * operator reaches it from PATH). An `alert` command was
 * routed here for years but never handled (its sender published to the event
 * topic anyway). Alerts come from the features themselves (UPS, split lock),
 * on `<base_topic>/<id>/alert`.
 */
export const CLI_COMMANDS = ['event', 'migrate-dhcp-hosts'] as const;

/** Commands that read no agent configuration, so they run before it is loaded (and from any directory). */
export const CONFIGLESS_COMMANDS: readonly string[] = ['migrate-dhcp-hosts'];

/**
 * Any positional command runs the CLI, which rejects the unknown ones: only a
 * bare invocation (systemd passes `--config` alone) starts the agent, so a
 * mistyped or retired command fails instead of starting a second agent.
 */
export function selectMode(command: string | undefined): 'agent' | 'cli' {
  return command === undefined ? 'agent' : 'cli';
}

const MIGRATION_USAGE = 'Usage: mqtt-system-agent migrate-dhcp-hosts [--dry-run] [--label <mac>=<text>]...';

/**
 * The migration's arguments back as argv, from minimist's parse. Anything else is refused: minimist
 * accepts any option, and a mistyped `--dryrun` dropped here would run the real migration.
 */
export function migrationArgv(args: Record<string, unknown>): string[] {
  const refuse = (what: string): never => {
    throw new Error(`migrate-dhcp-hosts: ${what}.\n${MIGRATION_USAGE}`);
  };
  const unknown = Object.keys(args).filter((key) => !['_', 'dry-run', 'label'].includes(key));
  if (unknown.length > 0) refuse(`unknown option ${unknown.map((key) => `--${key}`).join(', ')}`);
  const positionals = Array.isArray(args._) ? args._.slice(1) : [];
  if (positionals.length > 0) refuse(`unexpected argument ${positionals.join(' ')}`);
  const dryRun = args['dry-run'];
  if (dryRun !== undefined && dryRun !== true) refuse('--dry-run takes no value');
  const labels = args.label === undefined ? [] : Array.isArray(args.label) ? args.label : [args.label];
  if (!labels.every((label): label is string => typeof label === 'string')) refuse('--label needs <mac>=<text>');
  return [...(dryRun === true ? ['--dry-run'] : []), ...labels.flatMap((label: string) => ['--label', label])];
}

export async function runCli(command: string, args: any): Promise<void> {
  if (command === 'event') {
    return EventSender.send(args);
  }
  if (command === 'migrate-dhcp-hosts') {
    if ((await migrateDhcpHosts(migrationArgv(args))) !== 0) throw new Error('DHCP migration did not complete.');
    return;
  }
  throw new Error(`Unknown CLI command: ${command}. Supported: ${CLI_COMMANDS.join(', ')}.`);
}
