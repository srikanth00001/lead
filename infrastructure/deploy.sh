#!/bin/bash
# Update packages
sudo apt-get update -y
sudo apt-get upgrade -y

# Install Node.js
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs

# Install pm2 to keep app running
sudo npm install -g pm2

# Install git
sudo apt-get install -y git

# Clone your project
cd /home/ubuntu
git clone https://github.com/srikanth00001/lead.git
cd auth-service

# Install dependencies
npm install

# Build project
npm run build

# Start app with pm2
pm2 start dist/main.js --name auth-service
pm2 save
