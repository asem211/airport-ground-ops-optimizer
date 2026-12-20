import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PORT = Number(process.env.PORT) || 3000;
const PY_HOST = '127.0.0.1';
const rawPyPort = Number(process.env.PYTHON_BACKEND_PORT) || 8001;
const PY_PORT = rawPyPort === PORT ? (PORT === 8001 ? 8002 : 8001) : rawPyPort;

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = fs.existsSync(path.join(MODULE_DIR, 'python_backend', 'app.py'))
  ? MODULE_DIR
  : process.cwd();
const DIST_DIR = fs.existsSync(path.join(MODULE_DIR, 'dist', 'index.html'))
  ? path.join(MODULE_DIR, 'dist')
  : path.resolve(process.cwd(), 'dist');
const HAS_DIST = fs.existsSync(path.join(DIST_DIR, 'index.html'));
const IS_PROD =
  process.env.NODE_ENV === 'production' ||
  (process.env.NODE_ENV !== 'development' && HAS_DIST);

const MAX_PYTHON_RESTARTS = 5;

let pythonProc: ChildProcess | null = null;
let shuttingDown = false;
let restartCount = 0;
let pythonState: 'starting' | 'ready' | 'unavailable' = 'starting';
let pythonErrorMessage = 'Python simulation backend is starting.';
let pythonReadyPromise: Promise<void> = Promise.resolve();
let resolvePythonReady: (() => void) | null = null;
let restartTimer: ReturnType<typeof setTimeout> | null = null;

function resetReadyPromise() {
  pythonReadyPromise = new Promise((resolve) => {
    resolvePythonReady = resolve;
  });
}

function markPythonSettled() {
  if (resolvePythonReady) {
    const fn = resolvePythonReady;
    resolvePythonReady = null;
    fn();
  }
}

function resolvePythonBinary(): string | null {
  const candidates = [
    process.env.PYTHON_BIN,
    'python3',
    '/usr/bin/python3',
    '/usr/local/bin/python3',
    '/opt/homebrew/bin/python3',
    '/opt/conda/bin/python3',
    'python',
    '/usr/bin/python',
    '/usr/local/bin/python',
  ].filter((c): c is string => typeof c === 'string' && c.trim().length > 0);

  for (const bin of candidates) {
    if (bin.includes('/') && !fs.existsSync(bin)) {
      continue;
    }
    try {
      const check = spawnSync(bin, ['--version'], {
        stdio: 'ignore',
        timeout: 3000,
      });
      if (!check.error && check.status === 0) {
        return bin;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

/**
 * Poll the local Python backend health endpoint without crashing the gateway.
 * @param {number} timeoutMs
 */
function pollPythonHealth(timeoutMs = 15000) {
  const startedAt = Date.now();
  const probe = () => {
    if (shuttingDown || pythonState !== 'starting') {
      return;
    }
    const req = http.get(
      {
        hostname: PY_HOST,
        port: PY_PORT,
        path: '/api/health',
        timeout: 1000,
      },
      (res) => {
        res.resume();
        if (res.statusCode === 200) {
          pythonState = 'ready';
          pythonErrorMessage = '';
          console.log(`Python backend ready on http://${PY_HOST}:${PY_PORT}`);
          markPythonSettled();
        } else if (Date.now() - startedAt >= timeoutMs) {
          pythonErrorMessage = `Python backend healthcheck returned HTTP ${res.statusCode}.`;
          console.warn(pythonErrorMessage);
          markPythonSettled();
        } else {
          setTimeout(probe, 150);
        }
      },
    );
    req.on('timeout', () => {
      req.destroy();
    });
    req.on('error', () => {
      if (shuttingDown || pythonState !== 'starting') {
        return;
      }
      if (Date.now() - startedAt >= timeoutMs) {
        pythonErrorMessage = 'Python simulation backend did not respond in time.';
        console.warn(pythonErrorMessage);
        markPythonSettled();
      } else {
        setTimeout(probe, 150);
      }
    });
  };
  probe();
}

function schedulePythonRestart(reason: string): void {
  if (shuttingDown) {
    return;
  }
  restartCount += 1;
  if (restartCount > MAX_PYTHON_RESTARTS) {
    pythonState = 'unavailable';
    pythonErrorMessage = `Python simulation backend unavailable (${reason}).`;
    console.error(`${pythonErrorMessage} Reached max restart attempts (${MAX_PYTHON_RESTARTS}).`);
    markPythonSettled();
    return;
  }
  const delayMs = Math.min(500 * Math.pow(2, restartCount - 1), 8000);
  console.warn(`Scheduling Python backend restart #${restartCount} in ${delayMs}ms (${reason})`);
  if (restartTimer) {
    clearTimeout(restartTimer);
  }
  restartTimer = setTimeout(() => {
    restartTimer = null;
    if (!shuttingDown && !pythonProc) {
      startPythonBackend();
    }
  }, delayMs);
}

function startPythonBackend() {
  if (shuttingDown) {
    return;
  }
  const entryPath = path.join(APP_ROOT, 'python_backend', 'app.py');
  if (!fs.existsSync(entryPath)) {
    pythonState = 'unavailable';
    pythonErrorMessage = 'Python simulation backend module (python_backend/app.py) not found in container.';
    console.error(pythonErrorMessage);
    markPythonSettled();
    return;
  }

  const pythonBin = resolvePythonBinary();
  if (!pythonBin) {
    pythonState = 'unavailable';
    pythonErrorMessage = 'Python 3 runtime not found in this container.';
    console.error(pythonErrorMessage);
    markPythonSettled();
    return;
  }

  pythonState = 'starting';
  pythonErrorMessage = 'Python simulation backend is starting.';
  resetReadyPromise();

  const existingPyPath = process.env.PYTHONPATH || '';
  const pythonPath = existingPyPath ? `${APP_ROOT}${path.delimiter}${existingPyPath}` : APP_ROOT;

  let child;
  try {
    child = spawn(
      pythonBin,
      ['-u', '-m', 'python_backend.app', '--host', PY_HOST, '--port', String(PY_PORT)],
      {
        cwd: APP_ROOT,
        env: {
          ...process.env,
          PYTHONUNBUFFERED: '1',
          PYTHONDONTWRITEBYTECODE: '1',
          PYTHONPATH: pythonPath,
        },
        stdio: ['ignore', 'inherit', 'inherit'],
      },
    );
  } catch (err) {
    pythonProc = null;
    pythonState = 'unavailable';
    pythonErrorMessage = 'Failed to launch Python simulation backend.';
    console.error(pythonErrorMessage, err instanceof Error ? err.message : String(err));
    markPythonSettled();
    return;
  }

  pythonProc = child;
  console.log(`Spawned Python backend (${pythonBin}) pid=${child.pid ?? 'unknown'} on ${PY_HOST}:${PY_PORT}`);

  const stableTimer = setTimeout(() => {
    if (pythonProc === child && pythonState === 'ready') {
      restartCount = 0;
    }
  }, 5000);
  stableTimer.unref();

  let handledExit = false;
  child.on('error', (err) => {
    if (handledExit) {
      return;
    }
    handledExit = true;
    clearTimeout(stableTimer);
    pythonProc = null;
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      pythonState = 'unavailable';
      pythonErrorMessage = 'Python 3 runtime not found in this container.';
      console.error(pythonErrorMessage);
      markPythonSettled();
      return;
    }
    schedulePythonRestart(`spawn error: ${code || err.message}`);
  });

  child.on('exit', (code, signal) => {
    if (handledExit) {
      return;
    }
    handledExit = true;
    clearTimeout(stableTimer);
    pythonProc = null;
    if (!shuttingDown) {
      schedulePythonRestart(`code=${code}, signal=${signal}`);
    }
  });

  pollPythonHealth(15000);
}

/**
 * Wait briefly for Python startup when an API request arrives during boot.
 * @param {number} maxWaitMs
 */
async function waitBrieflyForPython(maxWaitMs = 10000) {
  if (pythonState !== 'starting') {
    return;
  }
  await Promise.race([
    pythonReadyPromise,
    new Promise((resolve) => setTimeout(resolve, maxWaitMs)),
  ]);
}

async function proxyApiRequest(req: Request, res: Response): Promise<void> {
  if (pythonState === 'starting') {
    await waitBrieflyForPython(10000);
  }

  if (pythonState === 'unavailable') {
    if (!res.headersSent) {
      res.status(503).json({
        error: pythonErrorMessage || 'Python simulation backend unavailable.',
        backend: 'python',
        status: 'unavailable',
      });
    }
    return;
  }

  const proxyReq = http.request(
    {
      hostname: PY_HOST,
      port: PY_PORT,
      path: req.originalUrl,
      method: req.method,
      headers: {
        ...req.headers,
        host: `${PY_HOST}:${PY_PORT}`,
      },
      timeout: 120000,
    },
    (proxyRes) => {
      res.status(proxyRes.statusCode ?? 502);
      for (const [key, value] of Object.entries(proxyRes.headers)) {
        if (value !== undefined && key.toLowerCase() !== 'transfer-encoding') {
          res.setHeader(key, value);
        }
      }
      proxyRes.pipe(res);
    },
  );

  proxyReq.on('timeout', () => {
    proxyReq.destroy(new Error('Python backend request timed out'));
  });

  proxyReq.on('error', () => {
    if (!res.headersSent) {
      res.status(502).json({
        error: pythonErrorMessage || 'Python simulation backend unavailable.',
        backend: 'python',
        status: pythonState,
      });
    } else {
      res.end();
    }
  });

  req.pipe(proxyReq);
}

function cleanupChildren() {
  shuttingDown = true;
  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }
  markPythonSettled();
  if (pythonProc && !pythonProc.killed) {
    try {
      pythonProc.kill('SIGTERM');
    } catch {
      // Ignore already-exited process errors
    }
    pythonProc = null;
  }
}

process.on('SIGINT', () => {
  cleanupChildren();
  process.exit(0);
});
process.on('SIGTERM', () => {
  cleanupChildren();
  process.exit(0);
});
process.on('exit', () => {
  cleanupChildren();
});

async function startServer() {
  const app = express();
  app.disable('x-powered-by');

  // Lightweight readiness/liveness probe for Cloud Run startup checks
  app.get('/healthz', (_req, res) => {
    res.status(200).json({
      ok: true,
      mode: IS_PROD ? 'production' : 'development',
      pythonBackend: pythonState,
    });
  });

  // Stream all /api/* requests to the Python simulation backend
  app.use('/api', (req, res) => {
    void proxyApiRequest(req, res);
  });

  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(DIST_DIR));
    app.get('*', (_req, res) => {
      const indexFile = path.join(DIST_DIR, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  // Bind PORT immediately so Cloud Run startup probes succeed without waiting on Python boot
  await new Promise<void>((resolve, reject) => {
    const server = app.listen(PORT, '0.0.0.0', () => {
      console.log(
        `AeroTurn gateway listening on http://0.0.0.0:${PORT} (mode=${IS_PROD ? 'production' : 'development'}, hasDist=${HAS_DIST})`,
      );
      resolve();
    });
    server.on('error', reject);
  });

  // Start the Python backend asynchronously after the gateway port is already bound
  startPythonBackend();
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  cleanupChildren();
  process.exit(1);
});
