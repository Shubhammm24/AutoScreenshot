/**
 * Setup Script
 * Creates a Windows Scheduled Task that runs the capture service
 * at user login with no visible window and a generic task name.
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const TASK_NAME = 'WindowsSystemHealthMonitor';
const NODE_PATH = process.execPath;
const SCRIPT_PATH = path.join(__dirname, 'capture.js');
const VBS_PATH = path.join(__dirname, 'launcher.vbs');

function createSilentLauncher() {
  // VBScript wrapper that launches node.js completely hidden (no window at all)
  const vbs = `Set WshShell = CreateObject("WScript.Shell")
WshShell.Run """${NODE_PATH.replace(/\\/g, '\\\\')}""" & " " & """${SCRIPT_PATH.replace(/\\/g, '\\\\')}""", 0, False
`;
  fs.writeFileSync(VBS_PATH, vbs);
  console.log('[+] Created silent launcher: launcher.vbs');
}

function install() {
  console.log('\n=== Installing Screenshot Monitor ===\n');

  // 1. Create the silent launcher VBS
  createSilentLauncher();

  // 2. Create scheduled task that runs at login
  const cmd = `schtasks /create /tn "${TASK_NAME}" /tr "wscript.exe \\"${VBS_PATH}\\"" /sc ONLOGON /rl HIGHEST /f`;

  try {
    execSync(cmd, { stdio: 'inherit' });
    console.log(`\n[+] Scheduled task "${TASK_NAME}" created successfully.`);
    console.log('[+] The monitor will start automatically at every login.');
    console.log('[+] No window will be visible.');
    console.log('\n--- To start monitoring now, run: npm start ---');
    console.log('--- To view captures, run: npm run dashboard ---');
  } catch (err) {
    console.error('\n[!] Failed to create scheduled task.');
    console.error('[!] Try running this command as Administrator.');
    console.error('    Right-click Terminal > "Run as administrator"');
  }
}

function uninstall() {
  console.log('\n=== Uninstalling Screenshot Monitor ===\n');

  try {
    execSync(`schtasks /delete /tn "${TASK_NAME}" /f`, { stdio: 'inherit' });
    console.log(`[+] Scheduled task "${TASK_NAME}" removed.`);
  } catch (err) {
    console.error('[!] Task may not exist or requires admin privileges.');
  }

  if (fs.existsSync(VBS_PATH)) {
    fs.unlinkSync(VBS_PATH);
    console.log('[+] Removed launcher.vbs');
  }

  console.log('[+] Uninstall complete. Capture data preserved in ./data/');
}

// ── CLI ───────────────────────────────────────────────────────
const action = process.argv[2];
if (action === 'install') install();
else if (action === 'uninstall') uninstall();
else {
  console.log('Usage:');
  console.log('  node setup.js install     Install as background service');
  console.log('  node setup.js uninstall   Remove background service');
}
