import 'dotenv/config';
import express from 'express';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const PORT = Number(process.env.PORT) || 3000;
const PY_HOST = '127.0.0.1';
const PY_PORT = Number(process.env.PYTHON_BACKEND_PORT) || 8001;

let pythonProc: ChildProcess | null = null;
let shuttingDown = false;

function startPythonBackend(): ChildProcess {
  const child = spawn('python3', ['-u', '-m', 'python_backend.app', '--host', PY_HOST, '--port', String(PY_PORT)], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PYTHONUNBUFFERED: '1',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });

  child.on('exit', (code, signal) => {
    pythonProc = null;
    if (!shuttingDown) {
      console.error(`Python backend exited unexpectedly (code=${code}, signal=${signal}); restarting...`);
      setTimeout(() => {
        if (!shuttingDown && !pythonProc) {
          pythonProc = startPythonBackend();
        }
      }, 500);
    }
  });

  return child;
}

function waitForPythonHealth(timeoutMs = 12000): Promise<void> {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const probe = () => {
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
            resolve();
          } else if (Date.now() - start >= timeoutMs) {
            reject(new Error(`Python backend healthcheck returned status ${res.statusCode}`));
          } else {
            setTimeout(probe, 100);
          }
        },
      );
      req.on('error', () => {
        if (Date.now() - start >= timeoutMs) {
          reject(new Error('Timed out waiting for Python backend healthcheck.'));
        } else {
          setTimeout(probe, 100);
        }
      });
    };
    probe();
  });
}

function proxyApiRequest(req: express.Request, res: express.Response): void {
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
      res.status(502).json({ error: 'Python simulation backend unavailable.' });
    } else {
      res.end();
    }
  });

  req.pipe(proxyReq);
}

function cleanupChildren() {
  shuttingDown = true;
  if (pythonProc && !pythonProc.killed) {
    pythonProc.kill('SIGTERM');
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
  pythonProc = startPythonBackend();
  await waitForPythonHealth();

  const app = express();
  app.disable('x-powered-by');

  // Stream all /api/* requests directly to the Python backend
  app.use('/api', proxyApiRequest);

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AeroTurn gateway listening on http://localhost:${PORT} (Python backend on ${PY_HOST}:${PY_PORT})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  cleanupChildren();
  process.exit(1);
});
