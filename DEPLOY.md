# Deploy n8n with Microstacks

A standalone, single-node Microstacks deployment of the stock n8n editor with
PostgreSQL. No model provider or Assistant sandbox is bundled.

```text
Caddy router
`-- n8n
    `-- postgres
```

PostgreSQL and the n8n editor each have a named state volume. Both containers
use the same fixed development password, `n8n-local-postgres`, via
`POSTGRES_PASSWORD` and `DB_POSTGRESDB_PASSWORD`. This password is public. Use
this stack only on a private, single-user deployment; do not expose PostgreSQL
or use this default on a shared or production deployment. n8n generates its
own encryption key and stores it in `n8n-state`.

The [README](README.md), [Sustainable Use License](LICENSE.md), and
[Enterprise License](LICENSE_EE.md) are from the upstream
[n8n 3.5.8 release](https://github.com/n8n-io/n8n/tree/98101c2431a70df6e0eadf8ea7dfc11cb8dde3cb),
which matches the pinned image in this stack.

## Deploy privately

On a fresh Mac deployment, run the command below and open
[n8n.microstacks.local](http://n8n.microstacks.local/). No password setup is
required. For an existing map, use the upgrade steps below instead.

```sh
stack deploy github.com/microstacks/n8n n8n.microstacks.local
```

Use Microstacks 0.7.1-alpha or newer. On your Linux
host, bind the router to a loopback address. Use `127.0.0.2` if OpenClaw is
already on `127.0.0.1:80`.

```sh
sudo stack deploy github.com/microstacks/n8n 127.0.0.2
```

To deploy a local checkout instead, run `sudo stack deploy "$PWD" 127.0.0.2`
from the repository. On your computer, open a private SSH tunnel:

```sh
ssh -N -L 127.0.0.1:8081:127.0.0.2:80 USER@HOST
```

Open [http://127.0.0.1:8081](http://127.0.0.1:8081) and create the n8n owner
account if needed. This stack uses HTTP behind the SSH tunnel. Do not bind it
to `0.0.0.0`. Inbound third-party webhooks need
a separately configured HTTPS endpoint; schedules and outbound API requests
don't need one.

## Workflows and Existing Data

Import [n8n templates](https://n8n.io/workflows/) in the editor, reconnect the
required accounts, and test before publishing. The optional
[MCP connection check](workflows/openclaw-tools.json) is inactive on import.
It requires a bearer credential before publishing and does not configure or
start an OpenClaw client.

Models and credentials can be configured in n8n for each workflow. To use the
optional Assistant, follow [n8n's self-hosted Assistant setup](https://docs.n8n.io/deploy/host-n8n/configure-n8n/set-up-n8n-assistant.md)
to configure a provider and a sandbox. Regular workflows do not require them.

### Upgrade an existing deployment

`POSTGRES_PASSWORD` only initializes a new database. If your existing map
uses a different password, change the role password as part of the redeploy.
Run this from the updated checkout on your Mac once the new version is
available on GitHub:

```sh
DOCKER_HOST=tcp://127.0.6.7:1983 sh scripts/set-local-postgres-password.sh &&
stack kill -r n8n.microstacks.local &&
stack deploy github.com/microstacks/n8n n8n.microstacks.local
```

This changes the PostgreSQL role password only. Keep `n8n-state` and
`n8n-postgres` to retain workflows, saved credentials, and the existing n8n
encryption key. The old `n8n-credentials` and `n8n-db-password` volumes are not
mounted or deleted. Workflows that
used **StackHub Models** need a stock model node instead. This stack no longer
mounts the old Models or Assistant sandbox volumes; it does not delete them.

A deployment without existing volumes starts with fresh data. If you used n8n
inside Personal Assistant, export your workflows from the old n8n editor and
import them here, then reconnect credentials. Do not delete the old volumes.
To preserve the full instance, plan a separate migration of the matching
PostgreSQL backup, n8n state, and encryption key together.

Back up the n8n state and PostgreSQL volumes together. Run
`python3 -m unittest discover -s tests` to check the manifests locally.
