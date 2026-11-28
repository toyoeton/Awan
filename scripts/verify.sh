#!/usr/bin/env bash
set -euo pipefail

npm run build
npm run lint
npm run test:unit
npm run test:local
