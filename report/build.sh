#!/bin/bash
# Build the report: .docx from build_report.js, then .pdf with LibreOffice,
# then report the page count (the course limit is 15 pages).
set -e
cd "$(dirname "$0")"
NODE_PATH="${NODE_PATH:-$HOME/docxgen/node_modules}" node build_report.js
soffice --headless --convert-to pdf --outdir . Final_Report_xv6_Scheduling.docx >/dev/null 2>&1
pdfinfo Final_Report_xv6_Scheduling.pdf | grep Pages
