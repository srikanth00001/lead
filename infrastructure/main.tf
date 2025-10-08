terraform {
  required_providers {
    digitalocean = {
      source  = "digitalocean/digitalocean"
      version = "~> 2.28"
    }
  }

  required_version = ">= 1.0.0"
}

provider "digitalocean" {
  token = var.do_token
}

resource "digitalocean_droplet" "auth_droplet" {
  name   = "auth-service-droplet"
  region = var.region
  size   = var.droplet_size
  image  = "ubuntu-22-04-x64"  # Latest stable Ubuntu

  ssh_keys = [
   "9c:24:dc:83:4a:69:19:64:13:a6:fe:5a:7a:55:f8:10"
  ]
}

output "droplet_ip" {
  value = digitalocean_droplet.auth_droplet.ipv4_address
}
