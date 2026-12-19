# PayLink Careers widget for Hostinger

1. In PayLink, enable the hiring company's public board and mark the desired openings **Public** and **Published**.
2. Open `paylink-careers.html` as text. Replace `YOUR-COMPANY-BOARD-CODE` in the first line with the company's public board code. Optionally set `--paylink-accent` to your brand color.
3. In Hostinger's website editor, open your Careers page and choose **Add elements → Embed code → Enter code**. Paste the complete snippet and choose **Embed code**.
4. Update the site and verify the published desktop and mobile views. Use a private window to verify that a listing's button opens the correct posting.

The snippet fetches the current public listings when a visitor loads the page. The public board code is visible in the web page's source and opens the matching public board in PayLink. Use a board code intended for sharing. Applications and proposals still require the existing PayLink access and sign-in flow.

The widget requires the PayLink release containing the public board cross-origin change and posting links. Deploy that release before publishing the widget. To roll back, remove the Embed code element or unpublish the public board in PayLink.
