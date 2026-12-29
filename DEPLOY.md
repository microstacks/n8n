# Deploy n8n with Microstacks

A standalone, single-node Microstacks deployment of the stock n8n editor with
PostgreSQL. No model provider or Assistant sandbox is bundled.

```text
Caddy router
`-- n8n
    `-- postgres
```

PostgreSQL and the n8n editor each have a named state volume. Both containers
read the PostgreSQL password via their standard `*_PASSWORD_FILE` environment
variables. n8n generates its own encryption key and stores it in `n8n-state`.
No credentials are committed to this repository.

The [README](README.md), [Sustainable Use License](LICENSE.md), and
[Enterprise License](LICENSE_EE.md) are from the upstream
[n8n 3.5.8 release](https://github.com/n8n-io/n8n/tree/98101c2431a70df6e0eadf8ea7dfc11cb8dde3cb),
which matches the pinned image in this stack.

## Deploy privately

From a checkout of this repository, prepare the password once on the Docker
engine where the stack will run. On macOS with Microstacks Sandbox:

```sh
DOCKER_HOST=tcp://127.0.6.7:1983 sh scripts/prepare-postgres.sh
```

On Linux, run `sudo sh scripts/prepare-postgres.sh` against the local Docker
engine. The helper generates a password on a fresh install if `POSTGRES_PASSWORD`
is unset. To choose your own, set it in the helper's environment before running
it (with `sudo --preserve-env=POSTGRES_PASSWORD` on Linux if needed). Stack does
not automatically send your terminal's environment to a GitHub deployment.

For an existing deployment, run the helper **before** taking the old stack
down. It reuses the password in the old `n8n-credentials` volume and checks that
the original encryption key is already present in `n8n-state`. Do not set a
different password when upgrading. Neither the database nor n8n's settings
file is modified. Keep all your existing volumes.

On a Mac, deploy and open [n8n.microstacks.local](http://n8n.microstacks.local/).
If the map already exists, run `stack kill -r n8n.microstacks.local` first;
this removes the running map, not its named volumes.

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

Redeploy into the same map on the same node without deleting the `n8n-state`,
`n8n-postgres`, or `n8n-db-password` volumes. The old `n8n-credentials` volume is
kept for migration but is no longer mounted by either service. Workflows that
used **StackHub Models** need a stock model node instead. This stack no longer
mounts the old Models or Assistant sandbox volumes; it does not delete them.

A deployment without existing volumes starts with fresh data. If you used n8n
inside Personal Assistant, export your workflows from the old n8n editor and
import them here, then reconnect credentials. Do not delete the old volumes.
To preserve the full instance, plan a separate migration of the matching
PostgreSQL backup, n8n state, and encryption key together.

Back up the n8n state, PostgreSQL, and password volumes together. Run
`python3 -m unittest discover -s tests` and `node --test tests/*.test.cjs` to
check the manifests and password migration locally.
