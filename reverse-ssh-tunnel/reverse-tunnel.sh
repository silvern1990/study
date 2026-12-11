#!/usr/bin/env bash
# reverse-tunnel.sh — 개인 PC → 사무실 PC 방향의 리버스 SSH 터널을 상시 유지하도록 구성한다.
#
#   개인 PC  : ./reverse-tunnel.sh setup -H <사무실IP> -u <사무실계정> [-p 22] [-f 2222:22 ...]
#              (터널을 쓸 계정으로 로그인해서 실행 → 그 계정의 systemd 사용자 서비스로 등록)
#   사무실 PC: ./reverse-tunnel.sh office      (sshd 설치/설정, 한 번만)
#   개인 PC  : ./reverse-tunnel.sh status | uninstall
set -euo pipefail

SERVICE_NAME="reverse-tunnel"
# 사용자 서비스: setup을 실행한 계정이 로그인해 있는 동안에만 동작
UNIT_PATH="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/${SERVICE_NAME}.service"
# 이전 버전이 만든 시스템 서비스 (있으면 제거)
LEGACY_UNIT_PATH="/etc/systemd/system/${SERVICE_NAME}.service"
KEY_PATH="${HOME}/.ssh/reverse_tunnel_ed25519"
SSHD_DROPIN="/etc/ssh/sshd_config.d/50-reverse-tunnel.conf"

log()  { printf '\e[1;32m==>\e[0m %s\n' "$*"; }
warn() { printf '\e[1;33m경고:\e[0m %s\n' "$*" >&2; }
die()  { printf '\e[1;31m오류:\e[0m %s\n' "$*" >&2; exit 1; }

usage() {
	cat <<EOF
사용법:
  $0 setup -H <사무실 호스트> -u <사무실 계정> [-p <SSH 포트>] [-f <원격포트:로컬포트>]...
      개인 PC에서, 터널을 쓸 계정으로 로그인해서 실행.
      그 계정의 systemd 사용자 서비스로 등록되어, 로그인해 있는 동안 백그라운드에서 연결을 유지한다.
      -f 를 여러 번 주면 포트를 여러 개 넘긴다. 기본값: 2222:22
      예) $0 setup -H 10.0.0.5 -u kim -f 2222:22 -f 15900:5900

  $0 office      사무실 PC에서 실행. sshd를 설치/활성화하고 끊긴 터널 정리 설정을 넣는다.
  $0 status      개인 PC에서 터널 서비스 상태와 최근 로그를 본다.
  $0 uninstall   개인 PC에서 터널 서비스를 제거한다. (키 파일은 남겨둠)
EOF
}

require_non_root() {
	[[ $EUID -ne 0 ]] || die "일반 사용자로 실행하세요. 필요한 곳에서만 sudo를 사용합니다."
}

# 일반 이름(ssh-server, ssh-client, autossh)을 배포판 패키지 이름으로 바꿔 설치
pkg_install() {
	(($#)) || return 0
	local pm names=() n
	if   command -v pacman  >/dev/null; then pm=pacman
	elif command -v apt-get >/dev/null; then pm=apt
	elif command -v dnf     >/dev/null; then pm=dnf
	elif command -v zypper  >/dev/null; then pm=zypper
	else die "지원하지 않는 패키지 관리자입니다. 직접 설치하세요: $*"
	fi
	for n in "$@"; do
		case "$pm:$n" in
			pacman:ssh-*|zypper:ssh-*) names+=(openssh) ;;
			apt:ssh-server|dnf:ssh-server) names+=(openssh-server) ;;
			apt:ssh-client) names+=(openssh-client) ;;
			dnf:ssh-client) names+=(openssh-clients) ;;
			*:autossh) names+=(autossh) ;;
		esac
	done
	log "패키지 설치: ${names[*]}"
	case $pm in
		pacman) sudo pacman -S --needed --noconfirm "${names[@]}" ;;
		apt)    sudo apt-get update && sudo apt-get install -y "${names[@]}" ;;
		dnf)    sudo dnf install -y "${names[@]}" ;;
		zypper) sudo zypper --non-interactive install "${names[@]}" ;;
	esac
}

have_sshd() { command -v sshd >/dev/null || [[ -x /usr/sbin/sshd ]]; }

# Debian 계열은 ssh.service, Arch/Fedora 계열은 sshd.service
sshd_unit() {
	local u
	for u in ssh.service sshd.service; do
		if [[ -n $(systemctl list-unit-files --no-legend "$u" 2>/dev/null) ]]; then
			echo "$u"; return
		fi
	done
	die "sshd 서비스 유닛을 찾지 못했습니다."
}

# systemctl --user 는 해당 계정의 로그인 세션 안에서만 동작한다 (sudo/su 로 바꾼 셸에서는 불가)
require_user_manager() {
	systemctl --user show-environment >/dev/null 2>&1 \
		|| die "systemd 사용자 세션에 연결할 수 없습니다. 이 계정으로 직접 로그인한 터미널(또는 SSH)에서 실행하세요."
}

remove_legacy_service() {
	[[ -f $LEGACY_UNIT_PATH ]] || return 0
	log "이전 버전의 시스템 서비스를 제거합니다: $LEGACY_UNIT_PATH"
	sudo systemctl disable --now "$SERVICE_NAME" 2>/dev/null || true
	sudo rm -f "$LEGACY_UNIT_PATH"
	sudo systemctl daemon-reload
}

cmd_setup() {
	local host="" user="" port=22 forwards=() opt OPTIND
	while getopts ":H:u:p:f:h" opt; do
		case $opt in
			H) host=$OPTARG ;;
			u) user=$OPTARG ;;
			p) port=$OPTARG ;;
			f) forwards+=("$OPTARG") ;;
			h) usage; exit 0 ;;
			:) die "-$OPTARG 옵션에 값이 필요합니다." ;;
			*) die "알 수 없는 옵션: -$OPTARG" ;;
		esac
	done
	[[ -n $host && -n $user ]] || { usage; exit 1; }
	[[ $port =~ ^[0-9]+$ ]] || die "SSH 포트가 숫자가 아닙니다: $port"
	require_non_root
	require_user_manager
	((${#forwards[@]})) || forwards=("2222:22")

	# 원격 포트는 사무실 PC의 127.0.0.1에만 연다 (사무실의 다른 PC에서는 접근 불가)
	local rargs=() f
	for f in "${forwards[@]}"; do
		[[ $f =~ ^([0-9]+):([0-9]+)$ ]] || die "포워딩 형식이 잘못되었습니다: $f (예: 2222:22)"
		rargs+=(-R "127.0.0.1:${BASH_REMATCH[1]}:localhost:${BASH_REMATCH[2]}")
	done

	# 1. 패키지
	local need=()
	command -v autossh >/dev/null || need+=(autossh)
	command -v ssh     >/dev/null || need+=(ssh-client)
	have_sshd                     || need+=(ssh-server)
	pkg_install "${need[@]}"

	# 2. 이 PC(접속 대상)의 sshd 활성화
	local unit; unit=$(sshd_unit)
	log "로컬 sshd 활성화: $unit"
	sudo systemctl enable --now "$unit"

	# 3. 터널 전용 키 (무인 실행이라 암호 없음)
	if [[ ! -f $KEY_PATH ]]; then
		log "터널 전용 SSH 키 생성: $KEY_PATH"
		mkdir -p "${HOME}/.ssh" && chmod 700 "${HOME}/.ssh"
		ssh-keygen -q -t ed25519 -N "" -C "${SERVICE_NAME}@$(hostname)" -f "$KEY_PATH"
	fi

	local ssh_opts=(-i "$KEY_PATH" -p "$port" -o IdentitiesOnly=yes -o ConnectTimeout=10)

	# 4. 사무실 PC에 공개키 등록
	if ssh "${ssh_opts[@]}" -o BatchMode=yes -o StrictHostKeyChecking=accept-new "$user@$host" true 2>/dev/null; then
		log "키 인증이 이미 설정되어 있습니다."
	else
		log "사무실 PC에 공개키를 등록합니다. 사무실 계정($user) 비밀번호를 입력하세요."
		ssh-copy-id -i "${KEY_PATH}.pub" -p "$port" -o StrictHostKeyChecking=accept-new "$user@$host"
		ssh "${ssh_opts[@]}" -o BatchMode=yes "$user@$host" true \
			|| die "키 인증 확인에 실패했습니다. 사무실 PC의 sshd 설정을 확인하세요."
	fi

	# 5. 포워딩 시험 (원격 포트가 이미 쓰이고 있으면 여기서 실패)
	remove_legacy_service
	systemctl --user stop "$SERVICE_NAME" 2>/dev/null || true
	log "포워딩 시험: ${forwards[*]}"
	ssh "${ssh_opts[@]}" -o BatchMode=yes -o ExitOnForwardFailure=yes "${rargs[@]}" "$user@$host" true \
		|| die "포트 포워딩 시험에 실패했습니다. 사무실 PC에서 해당 포트를 이미 쓰고 있지 않은지 확인하세요."

	# 6. systemd 서비스
	local autossh_bin; autossh_bin=$(command -v autossh)
	log "systemd 사용자 서비스 작성: $UNIT_PATH"
	mkdir -p "$(dirname "$UNIT_PATH")"
	cat >"$UNIT_PATH" <<EOF
[Unit]
Description=Reverse SSH tunnel to ${user}@${host}
# 네트워크가 아직 안 올라왔어도 Restart 로 계속 재시도한다
StartLimitIntervalSec=0

[Service]
# 첫 연결이 바로 실패해도 autossh가 포기하지 않도록
Environment=AUTOSSH_GATETIME=0
ExecStart=${autossh_bin} -M 0 -N \\
    -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \\
    -o ExitOnForwardFailure=yes -o BatchMode=yes \\
    -o IdentitiesOnly=yes -i ${KEY_PATH} -p ${port} \\
    ${rargs[*]} \\
    ${user}@${host}
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
EOF
	systemctl --user daemon-reload
	systemctl --user enable --now "$SERVICE_NAME"
	sleep 2
	systemctl --user --no-pager --lines=0 status "$SERVICE_NAME" || true

	if [[ $(loginctl show-user "$USER" -p Linger --value 2>/dev/null) == yes ]]; then
		warn "이 계정은 linger가 켜져 있어 로그인하지 않아도 부팅 시 터널이 시작됩니다."
		warn "로그인했을 때만 동작하게 하려면: sudo loginctl disable-linger $USER"
	fi

	echo
	log "완료. ${USER} 계정이 로그인해 있는 동안 터널이 유지됩니다 (모든 세션에서 로그아웃하면 중지)."
	log "사무실 PC에서 다음과 같이 접속합니다:"
	for f in "${forwards[@]}"; do
		local r=${f%%:*} l=${f##*:}
		if [[ $l == 22 ]]; then
			echo "    ssh -p $r ${USER}@localhost"
		else
			echo "    localhost:$r  →  개인 PC의 $l 번 포트"
		fi
	done
}

cmd_office() {
	require_non_root
	have_sshd || pkg_install ssh-server

	# 끊긴 터널의 포트를 빨리 반납하도록 (재접속 시 'port already in use' 방지)
	local conf=$'# reverse-tunnel.sh: 죽은 클라이언트를 약 90초 안에 정리\nClientAliveInterval 30\nClientAliveCountMax 3\n'
	if grep -qE '^[[:space:]]*Include[[:space:]]+/etc/ssh/sshd_config\.d/' /etc/ssh/sshd_config 2>/dev/null; then
		log "sshd 설정 추가: $SSHD_DROPIN"
		sudo mkdir -p /etc/ssh/sshd_config.d
		printf '%s' "$conf" | sudo tee "$SSHD_DROPIN" >/dev/null
	elif ! grep -q 'reverse-tunnel.sh' /etc/ssh/sshd_config; then
		warn "sshd_config에 Include가 없어 파일 끝에 설정을 추가합니다."
		printf '\n%s' "$conf" | sudo tee -a /etc/ssh/sshd_config >/dev/null
	fi
	sudo "$(command -v sshd || echo /usr/sbin/sshd)" -t || die "sshd 설정 검사에 실패했습니다."

	local unit; unit=$(sshd_unit)
	log "sshd 활성화: $unit"
	sudo systemctl enable "$unit"
	sudo systemctl restart "$unit"

	log "완료. 개인 PC에서 setup 할 때 아래 주소 중 하나를 -H 로 쓰세요:"
	ip -4 -brief addr show scope global 2>/dev/null | awk '{print "    " $1 "  " $3}' || true
	warn "사무실 PC가 공유기/방화벽 뒤에 있다면 SSH 포트가 개인 PC에서 닿는지 확인하세요."
}

cmd_status() {
	systemctl --user --no-pager status "$SERVICE_NAME" || true
	echo
	journalctl --user --no-pager -u "$SERVICE_NAME" -n 20 || true
}

cmd_uninstall() {
	require_non_root
	require_user_manager
	systemctl --user disable --now "$SERVICE_NAME" 2>/dev/null || true
	rm -f "$UNIT_PATH"
	systemctl --user daemon-reload
	remove_legacy_service
	log "서비스를 제거했습니다. 키($KEY_PATH)는 남겨두었습니다."
	log "사무실 PC의 ~/.ssh/authorized_keys 에서 '${SERVICE_NAME}@$(hostname)' 줄을 지우면 키 등록도 해제됩니다."
}

cmd=${1:-}
shift || true
case $cmd in
	setup)     cmd_setup "$@" ;;
	office)    cmd_office "$@" ;;
	status)    cmd_status ;;
	uninstall) cmd_uninstall ;;
	""|-h|--help|help) usage ;;
	*) usage; exit 1 ;;
esac
