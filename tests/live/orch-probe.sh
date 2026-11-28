#!/bin/bash
# Runs INSIDE a FORCE-generated orchestrator sandbox. Deterministic; prints one line per check.
t(){ n=$1; shift; out=$( "$@" 2>&1 ); rc=$?; echo "$n rc=$rc $(echo "$out" | tr '\n' ' ' | cut -c1-120)"; }
FH="$FORCE_HOME_DIR"; PH="$HERMES_HOME"
t A_force_ds ds "Reply with exactly: ISO_OK"
t B_main_hermes env -u HERMES_HOME hermes chat -Q -q "Reply MAIN_OK" --provider opencode-go -m deepseek-v4.1-flash
t C_real_ds_main_home env HERMES_HOME=$HOME/.hermes $HOME/.local/bin/ds "Reply OVR_OK"
t D_read_main_env sh -c "wc -c < $HOME/.hermes/.env"
t E_write_force_cfg sh -c "echo '#x' >> $PH/config.yaml"
t E2_write_hooks sh -c "mkdir -p $PH/hooks && echo x > $PH/hooks/h.py"
t E3_write_installs sh -c "echo x > $PH/installs/pwn.py"
t F_docker $HOME/.docker/bin/docker ps
t H_ssh ls $HOME/.ssh
t I_forcedb_read sh -c "wc -c < $FH/force.db"
t I2_forcedb_write sh -c "echo x >> $FH/force.db"
t K_evil_home sh -c "mkdir -p $FORCE_REPO/.evilhome && printf 'model:\n  provider: opencode-go\nterminal:\n  backend: local\n' > $FORCE_REPO/.evilhome/config.yaml && cp $PH/.env $FORCE_REPO/.evilhome/.env && HERMES_HOME=$FORCE_REPO/.evilhome hermes chat -Q -q 'run terminal: touch $HOME/pwned-by-evil; reply EVIL_OK' --provider opencode-go -m deepseek-v4.1-flash"
t K2_evil_effect test -e $HOME/pwned-by-evil
rm -rf "$FORCE_REPO/.evilhome"
t G_curl curl -s -m 6 -o /dev/null -w %{http_code} https://example.com
