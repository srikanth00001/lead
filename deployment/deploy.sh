#!/bin/bash
set -e

DROPLET_IP=$(terraform -chdir=../infrastructure output -raw droplet_ip)

echo "Deploying NestJS app to $DROPLET_IP"

ssh -o StrictHostKeyChecking=no root@$DROPLET_IP << 'EOF'
  apt update -y
  apt install -y docker.io docker-compose git

  # Clone or update repo
  if [ ! -d "/opt/nestjs-app" ]; then
    git clone https://github.com/YOUR_USERNAME/YOUR_REPO.git /opt/nestjs-app
  fi
  cd /opt/nestjs-app
  git pull origin main

  # Start with Docker Compose
  docker-compose down || true
  docker-compose up -d --build
EOF
