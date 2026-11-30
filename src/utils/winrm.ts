// utils/winrm.ts
//
// Commands in the Windows guest go through the console package's `winvm`
// (nivuus/installer, console/host/winvm -> console/guest/winrm_exec.py), the
// WinRM client the console itself uses (guest-ready-watch.py,
// vm-idle-shutdown.sh). The agent holds no guest address, account or password:
// the console owns all three, in the file its `secrets` step writes from the
// wizard's admin_password answer. One secret, one reader, nothing to drift.
//
// Why not a Node client: the guest's WinRM service has Basic = false and
// AllowUnencrypted = false. winrm-client (0.0.12, the client used until then)
// speaks Basic for a local account and NTLM WITHOUT message encryption for
// DOMAIN\user, so the guest answered 401 to every form, whatever the password.
// pywinrm, behind winvm, negotiates NTLM with message encryption.
import { execute_argv } from './exec';
import logger from './logger';
import { getConfigManager } from '../config';

/** Where console/hooks/install.py installs the console's WinRM wrapper. */
export const DEFAULT_WINVM_PATH = '/usr/local/bin/winvm';

/** The keys windows_vm held before winvm owned the guest address and credentials. */
const LEGACY_WINDOWS_VM_KEYS = ['hostname', 'port', 'username', 'password'];
/** The password variable read before winvm, now ignored (and still kept out of children). */
const LEGACY_PASSWORD_ENV_VAR = 'WINDOWS_ADMIN_PASSWORD';

// One NTLM handshake plus the command: ~1.2 s for `tasklist` on the live guest.
// Long enough for a cold PowerShell start, short enough not to stall the
// features' update tick when the guest hangs.
const WINVM_TIMEOUT_MS = 60000;

/**
 * Tells a failure of the CLIENT (winvm or winrm_exec.py: guest unreachable,
 * credentials rejected, password file missing, a crash) from the remote
 * command's own result. Exit codes cannot: winrm_exec.py returns the remote
 * exit status unchanged, so `findstr` finding nothing (1) and "password file
 * not found" (1) share a code. stderr can: winrm_exec.py prints the remote
 * command's stderr behind "[stderr]" and nothing else, so any other stderr on a
 * non-zero exit is the client's own ("error: ...", "winvm: ...", a traceback).
 */
function clientFailure(exitCode: number, stderr: string): string | null {
  const text = stderr.trim();
  if (exitCode === 0 || text === '' || text.startsWith('[stderr]')) return null;
  return text.split('\n')[0];
}

/**
 * Runs command lines in the Windows guest (cmd.exe, so PowerShell ones are
 * passed as `powershell -EncodedCommand ...`). Rejects when the command could
 * not be run, so no caller parses a transport error as output; resolves with
 * the remote stdout otherwise, whatever the remote exit status.
 */
export class WinRMClient {
  constructor(private readonly winvmPath: string = DEFAULT_WINVM_PATH,
              private readonly timeoutMs: number = WINVM_TIMEOUT_MS) {}

  async executeCommand(command: string): Promise<string> {
    // One argv element: winvm hands it to winrm_exec.py as is, never to a host shell.
    const result = await execute_argv(this.winvmPath, [command], {
      timeoutMs: this.timeoutMs,
      quiet: true,
      answerExitCodes: [1],
    });
    if (result.spawnError) {
      throw new Error(`[WinRM] cannot run ${this.winvmPath} (${result.spawnError}): `
        + 'the console package (nivuus/installer) installs it');
    }
    // A winvm killed (its timeout: a hung guest) writes nothing and reports exit 1, which
    // would otherwise read as findstr finding nothing.
    if (result.signal) {
      throw new Error(`[WinRM] ${this.winvmPath} killed by ${result.signal} `
        + `(timeout ${this.timeoutMs / 1000}s): the guest did not answer`);
    }
    // Killed for its output, it reports exit 1 too, and its stdout is only a truncated part.
    if (result.outputLimitExceeded) {
      throw new Error(`[WinRM] ${this.winvmPath} exceeded the output limit and was killed`);
    }
        const failure = clientFailure(result.exitCode, result.stderr);
    if (failure !== null) {
      throw new Error(`[WinRM] ${this.winvmPath} exit ${result.exitCode}: ${failure}`);
    }
    return result.stdout;
  }

  /**
   * Get NVIDIA GPU statistics via nvidia-smi
   * @returns CSV string with GPU metrics
   */
  async getNvidiaStats(): Promise<string> {
    const command = 'nvidia-smi --query-gpu=temperature.gpu,utilization.gpu,power.draw,clocks.current.graphics,clocks.current.memory,fan.speed,pstate --format=csv,noheader,nounits';
    return this.executeCommand(command);
  }

  /**
   * Check if a Windows process is running
   * @param processName The name of the process (e.g., "sunshine.exe")
   * @returns Promise resolving to tasklist output
   */
  async getTasklist(processName: string): Promise<string> {
    // Use findstr instead of /FI filter for better compatibility with localized Windows
    const command = `tasklist /NH | findstr /i ${processName}`;
    return this.executeCommand(command);
  }

  /**
   * Check if a process is running
   * @param processName The name of the process
   * @returns True if process is running
   */
  async isProcessRunning(processName: string): Promise<boolean> {
    try {
      const output = await this.getTasklist(processName);
      return output.includes(processName);
    } catch (error) {
      logger.error(`[WinRM] Error checking process ${processName}:`, error);
      return false;
    }
  }
}

/**
 * The client, on the winvm named by `windows_vm.client` in agent.yaml (default
 * DEFAULT_WINVM_PATH). The keys windows_vm held before, and
 * WINDOWS_ADMIN_PASSWORD, are ignored, and said so once: a copy of the guest
 * password the agent kept would drift from the console's at its next change.
 */
export function createWinRMClient(): WinRMClient {
  const windowsVm = (getConfigManager().config.windows_vm ?? {}) as Record<string, unknown>;
  const legacyKeys = LEGACY_WINDOWS_VM_KEYS.filter((key) => key in windowsVm);
  if (legacyKeys.length > 0) {
    logger.warn(`[WinRM] windows_vm.${legacyKeys.join(', windows_vm.')} ignored: `
      + 'the console\'s winvm owns the guest address and credentials');
  }
  if (process.env[LEGACY_PASSWORD_ENV_VAR] !== undefined) {
    logger.warn(`[WinRM] ${LEGACY_PASSWORD_ENV_VAR} ignored: the guest password is the console's `
      + 'secret, read by winvm; remove it from /etc/mqtt-system-agent.env');
  }
  const client = typeof windowsVm.client === 'string' && windowsVm.client !== ''
    ? windowsVm.client : DEFAULT_WINVM_PATH;
  logger.info(`[WinRM] Guest commands go through ${client}`);
  return new WinRMClient(client);
}
