#!/bin/bash

# Navigate to project folder
cd /opt/lead-crm/auth-service || exit

# Ensure we are on clean-main branch
git fetch --all
git checkout clean-main

# Reset local changes and pull latest code
git reset --hard
git pull origin clean-main

# Install/update dependencies
npm install

# Build project
npm run build

# Restart service with PM2
pm2 restart auth-service || pm2 start dist/src/main.js --name auth-service
pm2 save

echo "Deployment finished!"
