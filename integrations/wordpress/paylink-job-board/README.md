# PayLink Job Board for WordPress

1. Upload and activate the plugin ZIP in WordPress under **Plugins → Add Plugin → Upload Plugin**.
2. In PayLink, enable the hiring company's public board and generate its board code.
3. In WordPress under **Settings → PayLink Job Board**, save that company code.
4. Add a Shortcode block containing `[paylink_job_board]` to your Jobs page.

The plugin refreshes public listings on request and caches them for up to one minute. If WordPress or a CDN caches the entire page, exclude the Jobs page from that cache or set a matching expiration. The site lists public jobs from one configured company board. Applications and proposals continue on PayLink, where visitors enter the company board code to find their posting and request access.
