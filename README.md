# WinSvcHost Monitor

A silent, background screenshot monitoring service for Windows. It captures screenshots at regular intervals, stores them efficiently with thumbnails, and provides a secure web dashboard to view them from anywhere.

**Disclaimer**: This tool is designed for personal system monitoring, parental control, or authorized enterprise use. Do not use this tool on computers you do not own or have explicit permission to monitor.

## Features

- **Stealth Background Execution**: Runs completely hidden without any visible command prompt windows.
- **Automated Startup**: Installs as a Windows Scheduled Task to run automatically upon user login.
- **Efficient Storage**: Compresses screenshots as JPEGs and generates lightweight thumbnails to save disk space.
- **Auto-Cleanup**: Automatically deletes old captures (default retention is 7 days).
- **Secure Web Dashboard**: Password-protected interface to browse, filter, and view captures.
- **Remote Access**: Built-in tunneling support to securely access the dashboard over the internet from any device.

## Prerequisites

- Windows Operating System
- [Node.js](https://nodejs.org/) (v14 or higher recommended)

## Installation

1. Clone or download this repository.
2. Open a terminal (Command Prompt or PowerShell) in the project directory.
3. Install dependencies:
   ```bash
   npm install
   ```

## Usage

### 1. Running the Capture Service Manually

To test the capture service without installing it in the background:
```bash
npm start
```
*Press `Ctrl+C` to stop.*

### 2. Installing as a Background Service

To have the monitor run silently in the background every time you log into Windows:
1. Open an Administrator Terminal (Right-click Terminal/Command Prompt > "Run as administrator").
2. Run the installation script:
   ```bash
   npm run install-service
   ```
*This creates a hidden Windows Scheduled Task named `WindowsSystemHealthMonitor`.*

To uninstall the background service:
```bash
npm run uninstall-service
```

### 3. Viewing the Dashboard

To view the captured screenshots on your local network:
```bash
npm run dashboard
```
Then open your web browser and go to `http://localhost:7749`.

**Default Login Credentials:**
- **Username**: admin
- **Password**: shot@2026

*Note: You should change these credentials in `data/config.json` after running the dashboard for the first time.*

### 4. Remote Dashboard Access (Over the Internet)

If you want to access the dashboard from outside your local network (e.g., from your phone):
```bash
npm run dashboard:remote
```
This will start the server and print a secure, temporary URL you can use from any device.

## Configuration

You can customize the behavior of the capture service by editing the `CONFIG` object in `capture.js`:

- `captureIntervalMs`: How often to take a screenshot (default: 60,000ms / 1 minute).
- `imageQuality`: JPEG compression quality (default: 60).
- `maxStorageDays`: How long to keep screenshots before deleting them (default: 7 days).

Dashboard configuration (like credentials) is automatically generated in `data/config.json` after the dashboard is run for the first time.

## Tech Stack

- **Node.js**
- **better-sqlite3**: Local database for indexing captures.
- **screenshot-desktop**: Multi-platform screenshot library.
- **sharp**: High-performance image processing (compression & thumbnails).
- **express**: Web server for the dashboard.
- **localtunnel**: Exposes the local dashboard to the internet securely.
