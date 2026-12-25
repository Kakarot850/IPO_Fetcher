#!/bin/sh
# Read-only VPS diagnostic script: inspects system resources, running & stopped Docker
# containers, all occupied ports, and checks for any conflicts before deploying ipo_tele.

set -u

divider() {
  printf '\n====================================================================\n'
  printf ' %s\n' "$1"
  printf '====================================================================\n'
}

divider "1. SYSTEM, CPU, MEMORY & DISK"
if [ -f /etc/os-release ]; then
  grep -E '^(PRETTY_NAME|ID|VERSION_ID)=' /etc/os-release || true
fi
printf 'Kernel / Arch : %s\n' "$(uname -srm)"
if command -v systemd-detect-virt >/dev/null 2>&1; then
  printf 'Virtualization: %s\n' "$(systemd-detect-virt 2>/dev/null || echo unknown)"
fi
if command -v nproc >/dev/null 2>&1; then
  printf 'CPU Cores     : %s\n' "$(nproc)"
fi
if command -v lscpu >/dev/null 2>&1; then
  lscpu 2>/dev/null | grep -E 'Model name|Architecture|CPU\(s\):' || true
fi
printf 'Uptime / Load : %s\n' "$(uptime)"

printf '\n-- Memory --\n'
free -h 2>/dev/null || cat /proc/meminfo | head -n 6

printf '\n-- Disk Usage --\n'
df -h / /var/lib/docker 2>/dev/null | awk '!seen[$0]++'

printf '\n-- Top Memory Processes --\n'
ps -eo pid,user,%mem,%cpu,comm --sort=-%mem 2>/dev/null | head -n 10 || true

divider "2. DOCKER & COMPOSE STATUS"
DOCKER_OK=0
if command -v docker >/dev/null 2>&1; then
  docker --version || true
  docker compose version 2>/dev/null || docker-compose --version 2>/dev/null || echo "docker compose: NOT installed"
  if docker info >/dev/null 2>&1; then
    DOCKER_OK=1
    DOCKER_CMD="docker"
  elif command -v sudo >/dev/null 2>&1 && sudo -n docker info >/dev/null 2>&1; then
    DOCKER_OK=1
    DOCKER_CMD="sudo docker"
    echo "(Note: current user '$USER' needs sudo for docker; run 'sudo usermod -aG docker $USER' for CI/CD)"
  else
    echo "WARNING: Docker is installed, but daemon is unreachable or requires sudo password."
  fi
else
  echo "Docker: NOT installed"
fi

divider "3. RUNNING CONTAINERS (UP)"
if [ "$DOCKER_OK" -eq 1 ]; then
  RUNNING_COUNT="$($DOCKER_CMD ps -q | wc -l | tr -d ' ')"
  printf 'Running containers: %s\n\n' "$RUNNING_COUNT"
  if [ "$RUNNING_COUNT" -gt 0 ]; then
    $DOCKER_CMD ps --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
    printf '\n-- Compose Projects & Live Resource Usage --\n'
    $DOCKER_CMD stats --no-stream --format 'table {{.Name}}\t{{.CPUPerc}}\t{{.MemUsage}}\t{{.NetIO}}' 2>/dev/null || true
  fi
else
  echo "(Skipped — Docker unavailable)"
fi

divider "4. STOPPED / EXITED / DOWN CONTAINERS"
if [ "$DOCKER_OK" -eq 1 ]; then
  DOWN_IDS="$($DOCKER_CMD ps -aq --filter status=exited --filter status=dead --filter status=created --filter status=paused)"
  if [ -n "$DOWN_IDS" ]; then
    $DOCKER_CMD ps -a \
      --filter status=exited \
      --filter status=dead \
      --filter status=created \
      --filter status=paused \
      --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'
  else
    echo "None — no stopped or crashed containers."
  fi

  printf '\n-- Docker Networks & Volumes --\n'
  $DOCKER_CMD network ls --format '  net: {{.Name}} ({{.Driver}})' 2>/dev/null || true
  $DOCKER_CMD volume ls --format '  vol: {{.Name}}' 2>/dev/null || true
else
  echo "(Skipped — Docker unavailable)"
fi

divider "5. LISTENING TCP PORTS (HOST & CONTAINERS)"
collect_ports() {
  if command -v ss >/dev/null 2>&1; then
    if command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then
      sudo ss -tlnpH
    else
      ss -tlnpH 2>/dev/null || ss -tlnH
    fi
  elif command -v netstat >/dev/null 2>&1; then
    netstat -tlnp 2>/dev/null || netstat -tln
  fi
}

PORT_LINES="$(collect_ports)"
if [ -n "$PORT_LINES" ]; then
  printf '%-26s %-10s %s\n' "LISTEN ADDRESS:PORT" "PORT" "PROCESS / OWNER"
  printf '%-26s %-10s %s\n' "-------------------" "----" "---------------"
  printf '%s\n' "$PORT_LINES" | awk '
    {
      addr = $4
      proc = ""
      for (i = 6; i <= NF; i++) proc = proc (i > 6 ? " " : "") $i
      n = split(addr, parts, ":")
      port = parts[n]
      if (port ~ /^[0-9]+$/) {
        printf "%-26s %-10s %s\n", addr, port, (proc != "" ? proc : "(run with sudo to see PID)")
      }
    }
  ' | sort -k2,2n -u
else
  echo "Could not read listening sockets (neither ss nor netstat available)."
fi

# Build flat list of all occupied TCP ports (from host sockets + Docker port mappings)
USED_PORTS="$(
  {
    printf '%s\n' "$PORT_LINES" | awk '{n=split($4,a,":"); if (a[n] ~ /^[0-9]+$/) print a[n]}'
    if [ "$DOCKER_OK" -eq 1 ]; then
      $DOCKER_CMD ps --format '{{.Ports}}' | tr ',' '\n' | sed -n 's/.*:\([0-9][0-9]*\)->.*/\1/p'
    fi
  } | sort -nu
)"

printf '\nAll occupied TCP ports: %s\n' "$(printf '%s ' $USED_PORTS)"

divider "6. PM2 / NODE / SYSTEMD SERVICES (IF ANY)"
if command -v node >/dev/null 2>&1; then
  printf 'Host Node.js  : %s\n' "$(node -v)"
else
  echo "Host Node.js  : not installed (not needed if using Docker)"
fi
if command -v pm2 >/dev/null 2>&1; then
  echo "-- PM2 processes --"
  pm2 list 2>/dev/null || true
fi

divider "7. IPO_TELE CONFLICT CHECK & RECOMMENDED CONFIG"
port_in_use() {
  printf '%s\n' "$USED_PORTS" | grep -qx "$1"
}

for P in 80 443 3000 3180 5432 8080; do
  if port_in_use "$P"; then
    printf '  Port %-5s : IN USE\n' "$P"
  else
    printf '  Port %-5s : free\n' "$P"
  fi
done

RECOMMENDED_PORT=""
for CANDIDATE in 3180 3280 3380 3480 3580 3000; do
  if ! port_in_use "$CANDIDATE"; then
    RECOMMENDED_PORT="$CANDIDATE"
    break
  fi
done

if [ -d /opt/ipo_tele ]; then
  echo "  /opt/ipo_tele : ALREADY EXISTS"
else
  echo "  /opt/ipo_tele : free (ready to clone)"
fi

if [ "$DOCKER_OK" -eq 1 ]; then
  EXISTING_IPO="$($DOCKER_CMD ps -a --format '{{.Names}}' | grep -iE 'ipo[-_]tele' || true)"
  if [ -n "$EXISTING_IPO" ]; then
    printf '  Existing ipo_tele containers: %s\n' "$EXISTING_IPO"
  else
    echo "  Container names (ipo_tele*) : no conflicts"
  fi
fi

printf '\n>> Recommended PORT for /opt/ipo_tele/.env: PORT=%s\n' "${RECOMMENDED_PORT:-3980}"
printf '====================================================================\n'
