import subprocess

import modal


APP_NAME = "german-bridge-champion-worker"
PORT = 8080
SECRET_NAME = "german-bridge-champion-worker"


app = modal.App(APP_NAME)

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("ca-certificates", "curl")
    .run_commands(
        "curl -fsSL https://deb.nodesource.com/setup_22.x | bash -",
        "apt-get install -y nodejs",
        "corepack enable",
    )
    .add_local_file("package.json", "/app/package.json", copy=True)
    .add_local_file("pnpm-lock.yaml", "/app/pnpm-lock.yaml", copy=True)
    .workdir("/app")
    .run_commands("pnpm install --frozen-lockfile --ignore-scripts")
    .add_local_dir("src", "/app/src")
    .add_local_dir("bot-worker", "/app/bot-worker")
    .add_local_file("tsconfig.json", "/app/tsconfig.json")
)


@app.function(
    image=image,
    secrets=[modal.Secret.from_name(SECRET_NAME)],
    cpu=16.0,
    memory=8192,
    timeout=120,
    min_containers=0,
    max_containers=4,
    scaledown_window=300,
    env={
        "NODE_ENV": "production",
        "PORT": str(PORT),
        "CHAMPION_FULL_STRENGTH_THINK_MS": "30000",
        "CHAMPION_PARALLEL_WORKERS": "16",
        "CHAMPION_SEARCH_PROFILE": "balanced",
    },
)
@modal.concurrent(max_inputs=1)
@modal.web_server(PORT, startup_timeout=45)
def web():
    subprocess.Popen(["pnpm", "tsx", "bot-worker/server.ts"], cwd="/app")
