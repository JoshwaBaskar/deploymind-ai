#!/usr/bin/env bash
set -euo pipefail

echo "[1/3] TypeScript Check..."
npm run lint

echo "[2/3] Production Frontend Build..."
npm run build

echo "[3/3] Node & Python Test Suites..."
npm test
