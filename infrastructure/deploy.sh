#!/bin/bash

# Navigate to project folder
cd /opt/lead-crm/auth-service || exit

# Pull latest code
git reset --hard
git pull origin main

# Install/update dependencies
npm install

# Build project
npm run build

# Restart service with PM2
pm2 restart auth-service || pm2 start dist/main.js --name auth-service
pm2 save

echo "Deployment finished!"
