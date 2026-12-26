# Umbra's website

A small website for your own Cloudflare account. It connects your phone with Umbra on your Mac: the Mac calls the website, and whatever the phone asks goes through that call. Everything you see comes from your Mac, so the website never needs an update and stores nothing but a fingerprint of the Mac it belongs to.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/8b00d8/umbra/tree/main/web)

Then open Umbra on the Mac, **Settings → iPhone → Anywhere: Cloudflare**, and enter the website's address. The first Mac that connects owns it; to give it to another Mac, delete the Worker and deploy it again. A phone only gets in with a code from the Mac's screen.

It needs no domain and fits Cloudflare's free plan for normal personal use.
