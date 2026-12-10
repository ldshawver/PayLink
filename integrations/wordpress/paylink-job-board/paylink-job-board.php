<?php
/**
 * Plugin Name: PayLink Job Board
 * Description: Show your company's public PayLink job postings with [paylink_job_board].
 * Version: 1.0.0
 * Requires PHP: 7.4
 */

defined('ABSPATH') || exit;

function paylink_jobs_register_settings() {
    register_setting('paylink_jobs', 'paylink_jobs_board_code', array(
        'type' => 'string',
        'default' => '',
        'sanitize_callback' => function ($value) {
            $value = strtoupper(sanitize_text_field($value));
            return preg_match('/^[A-Z0-9 -]{1,80}$/D', $value) ? $value : '';
        },
    ));
    add_settings_section('paylink_jobs_connection', '', '__return_empty_string', 'paylink_jobs');
    add_settings_field('paylink_jobs_board_code', 'Company board code', function () {
        printf(
            '<input type="password" id="paylink_jobs_board_code" name="paylink_jobs_board_code" value="%s" autocomplete="off">',
            esc_attr(get_option('paylink_jobs_board_code', ''))
        );
    }, 'paylink_jobs', 'paylink_jobs_connection', array('label_for' => 'paylink_jobs_board_code'));
}
add_action('admin_init', 'paylink_jobs_register_settings');

function paylink_jobs_settings_page() {
    if (!current_user_can('manage_options')) {
        return;
    }
    echo '<div class="wrap"><h1>PayLink Job Board</h1><p>Add the shortcode <code>[paylink_job_board]</code> to your Jobs page.</p><form method="post" action="options.php">';
    settings_fields('paylink_jobs');
    do_settings_sections('paylink_jobs');
    submit_button();
    echo '</form></div>';
}
add_action('admin_menu', function () {
    add_options_page('PayLink Job Board', 'PayLink Job Board', 'manage_options', 'paylink_jobs', 'paylink_jobs_settings_page');
});

function paylink_jobs_shortcode() {
    $code = get_option('paylink_jobs_board_code', '');
    if (!$code) {
        return '';
    }

    $key = 'paylink_jobs_' . hash('sha256', $code);
    $jobs = get_transient($key);
    if ($jobs === false) {
        $response = wp_safe_remote_post('https://mypaylink.app/api/public/job-board/board', array(
            'headers' => array('Content-Type' => 'application/json', 'Accept' => 'application/json'),
            'body' => wp_json_encode(array('code' => $code)),
            'timeout' => 5,
            'redirection' => 0,
            'limit_response_size' => 2 * MB_IN_BYTES,
        ));
        if (is_wp_error($response) || wp_remote_retrieve_response_code($response) !== 200) {
            return '<p>Job listings are temporarily unavailable.</p>';
        }
        $board = json_decode(wp_remote_retrieve_body($response), true);
        if (!isset($board['postings']) || !is_array($board['postings'])) {
            return '<p>Job listings are temporarily unavailable.</p>';
        }
        $jobs = array();
        foreach ($board['postings'] as $row) {
            if (!is_array($row) || !isset($row['title']) || !is_string($row['title'])) {
                continue;
            }
            $jobs[] = array(
                'title' => $row['title'],
                'description' => isset($row['description']) && is_string($row['description']) ? $row['description'] : '',
            );
        }
        set_transient($key, $jobs, MINUTE_IN_SECONDS);
    }
    if (!$jobs) {
        return '<p>No open job postings.</p>';
    }

    $html = '<ul class="paylink-job-board">';
    foreach ($jobs as $job) {
        $html .= '<li><h3>' . esc_html($job['title']) . '</h3>';
        if ($job['description'] !== '') {
            $html .= wpautop(esc_html($job['description']));
        }
        $html .= '</li>';
    }
    return $html . '</ul><p><a href="' . esc_url('https://mypaylink.app/jobs') . '">Continue to the PayLink job board</a></p>';
}
add_shortcode('paylink_job_board', 'paylink_jobs_shortcode');
