import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import fs from "node:fs";

const execFileAsync = promisify(execFile);

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 60;

/**
 * POST /api/v1/scan/run
 *
 * Triggers the crypto scanner on GitHub Actions via workflow_dispatch.
 * Fixed version: env vars are read at REQUEST time (not module load time)
 * so dashboard bindings are always picked up, and the error response
 * includes a diagnostic list of visible env var NAMES (never values).
 */

const GITHUB_REPO_DEFAULT = "karo7050/crypto-scanner";
const SCANNER_DIR = path.resolve(process.cwd(), "download/crypto_scanner");
const SCANNER_SCRIPT = path.join(SCANNER_DIR, "run_scanner.py");
const PYTHON_BIN = process.env.PYTHON_BIN || "python3";

interface ScanSummary {
  total: number;
  longs: number;
  shorts: number;
}

function envDebug() {
  try {
    const allKeys = Object.keys(process.env as unknown as Record<string, string>);
    return {
      GITHUB_TOKEN_present: Boolean(process.env.GITHUB_TOKEN),
      SUPABASE_URL_present: Boolean(process.env.SUPABASE_URL),
      SUPABASE_KEY_present: Boolean(
        process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_ANON_KEY,
      ),
      env_key_names: allKeys.filter((k) => k.toUpperCase() === k).sort(),
    };
  } catch (err) {
    return { introspection_error: String(err) };
  }
}

export async function POST() {
  // Read env at REQUEST time so runtime bindings from the dashboard
  // are always picked up, even if they were added after cold start.
  const GITHUB_TOKEN = (process.env.GITHUB_TOKEN || "").trim();
  const GITHUB_REPO = (process.env.GITHUB_REPO || GITHUB_REPO_DEFAULT).trim();

  if (GITHUB_TOKEN) {
    const result = await triggerGitHubActionsScan(GITHUB_TOKEN, GITHUB_REPO);
    if (result.success) {
      const stats = await readSignalStats();
      return NextResponse.json({
        status: "triggered",
        ...stats,
        message:
          "Scan triggered on GitHub Actions. Results will appear in ~5 minutes.",
        workflow_url: result.workflow_url,
      });
    }
  }

  // Fallback: try running Python locally (only works in dev)
  if (fs.existsSync(SCANNER_SCRIPT)) {
    return await runLocalScan();
  }

  return NextResponse.json(
    {
      status: "error",
      error:
        "Cannot trigger scan. Set GITHUB_TOKEN env var to use GitHub Actions, or run locally with Python.",
      env: envDebug(),
    },
    { status: 502 },
  );
}

async function triggerGitHubActionsScan(
  GITHUB_TOKEN: string,
  GITHUB_REPO: string,
): Promise<{ success: boolean; workflow_url?: string }> {
  try {
    const url = `https://api.github.com/repos/${GITHUB_REPO}/actions/workflows/crypto-scanner.yml/dispatches`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${GITHUB_TOKEN}`,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ref: "main",
      }),
    });

    if (res.status === 204 || res.ok) {
      return {
        success: true,
        workflow_url: `https://github.com/${GITHUB_REPO}/actions`,
      };
    }

    const text = await res.text();
    console.error("[scan/run] GitHub API error:", res.status, text);
    return { success: false };
  } catch (err) {
    console.error("[scan/run] GitHub dispatch failed:", err);
    return { success: false };
  }
}

async function readSignalStats(): Promise<
  ScanSummary & { active: number; new_signals: number }
> {
  const url = process.env.SUPABASE_URL?.trim();
  const key =
    process.env.SUPABASE_SERVICE_KEY?.trim() ||
    process.env.SUPABASE_ANON_KEY?.trim();
  if (!url || !key) {
    return { total: 0, longs: 0, shorts: 0, active: 0, new_signals: 0 };
  }

  try {
    const sb = createClient(url, key, { auth: { persistSession: false } });
    const { data, error } = await sb
      .from("signals")
      .select("direction,status")
      .order("created_at", { ascending: false })
      .limit(100);

    if (error || !data) {
      return { total: 0, longs: 0, shorts: 0, active: 0, new_signals: 0 };
    }

    const total = data.length;
    const longs = data.filter((s) => s.direction === "LONG").length;
    const shorts = data.filter((s) => s.direction === "SHORT").length;
    const active = data.filter((s) => s.status === "ACTIVE").length;

    return { total, longs, shorts, active, new_signals: 0 };
  } catch {
    return { total: 0, longs: 0, shorts: 0, active: 0, new_signals: 0 };
  }
}

async function runLocalScan() {
  try {
    const { stdout, stderr } = await execFileAsync(
      PYTHON_BIN,
      [SCANNER_SCRIPT, "--headless"],
      {
        cwd: SCANNER_DIR,
        timeout: 50_000,
        maxBuffer: 4 * 1024 * 1024,
        env: {
          ...process.env,
          PYTHONUNBUFFERED: "1",
          TZ: "Asia/Tehran",
          HEADLESS: "1",
        },
      },
    );

    const stats = await readSignalStats();
    if (stderr && !stdout) {
      return NextResponse.json(
        { status: "partial", ...stats, warning: "Scanner produced stderr" },
        { status: 202 },
      );
    }
    return NextResponse.json({ status: "ok", ...stats });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const stats = await readSignalStats();
    return NextResponse.json(
      { status: "error", ...stats, error: message },
      { status: 502 },
    );
  }
}
