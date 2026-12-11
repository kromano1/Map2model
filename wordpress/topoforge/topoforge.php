<?php
/**
 * Plugin Name:       TopoForge 3D Map Models
 * Plugin URI:        https://github.com/kromano1/map2model
 * Description:       Turn any place on Earth into a 3D-printable model (terrain, buildings, roads, water, parks, trees) and export 3MF/STL, right in the browser. Add it to any page with the [topoforge] shortcode.
 * Version:           1.4.0
 * Requires at least: 5.0
 * Requires PHP:      7.2
 * License:           MIT
 * Text Domain:       topoforge
 */

if (!defined('ABSPATH')) {
	exit;
}

define('TOPOFORGE_VERSION', '1.4.0');

/**
 * [topoforge] shortcode.
 *
 * Attributes (all optional):
 *   height     CSS height of the app, e.g. "85vh" or "800px" (default 85vh)
 *   area       start area as "west,south,east,north" in degrees
 *   shape      rectangle | square | circle | hexagon
 *   fullscreen "yes" to show an "Open full screen" link under the app (default yes)
 *   schema     "yes" to describe the tool to search engines (schema.org JSON-LD, default yes)
 *
 * The app runs in an iframe so the theme's styles and the app's styles never
 * affect each other. Every map, elevation and building service is called from
 * the visitor's browser; the plugin itself stores nothing and calls nothing.
 */
function topoforge_shortcode($atts) {
	$atts = shortcode_atts(
		array(
			'height'     => '85vh',
			'area'       => '',
			'shape'      => '',
			'fullscreen' => 'yes',
			'schema'     => 'yes',
		),
		$atts,
		'topoforge'
	);

	$height = preg_match('/^\d{1,4}(\.\d+)?(px|vh|em|rem|%)$/', trim($atts['height'])) ? trim($atts['height']) : '85vh';

	$query = array();
	$area  = topoforge_clean_area($atts['area']);
	if ($area === '' && isset($_GET['area'])) {
		// lets visitors share links like /map-page/?area=...&shape=circle
		$area = topoforge_clean_area(wp_unslash($_GET['area']));
	}
	if ($area !== '') {
		$query['area'] = $area;
	}
	$shape = strtolower(trim($atts['shape']));
	if ($shape === '' && isset($_GET['shape'])) {
		$shape = strtolower(trim(sanitize_text_field(wp_unslash($_GET['shape']))));
	}
	if (in_array($shape, array('rectangle', 'square', 'circle', 'hexagon'), true)) {
		$query['shape'] = $shape;
	}

	$src = plugins_url('app/index.html', __FILE__);
	$src = add_query_arg(array_merge(array('v' => TOPOFORGE_VERSION), $query), $src);

	$html  = '<div class="topoforge-embed" style="width:100%;max-width:100%;margin:0 0 1em;">';
	$html .= sprintf(
		'<iframe src="%1$s" title="%2$s" style="display:block;width:100%%;height:%3$s;min-height:560px;border:0;border-radius:8px;background:#f4f4f1;" allow="fullscreen; clipboard-write" loading="lazy"></iframe>',
		esc_url($src),
		esc_attr__('TopoForge 3D map model maker', 'topoforge'),
		esc_attr($height)
	);
	if (strtolower($atts['fullscreen']) !== 'no') {
		$html .= sprintf(
			'<p style="margin:.4em 0 0;font-size:.9em;text-align:right;"><a href="%1$s" target="_blank" rel="noopener">%2$s</a></p>',
			esc_url($src),
			esc_html__('Open full screen', 'topoforge')
		);
	}
	$html .= '</div>';
	if (strtolower($atts['schema']) !== 'no') {
		$html .= topoforge_schema();
	}
	return $html;
}
add_shortcode('topoforge', 'topoforge_shortcode');

/**
 * schema.org description of the embedded tool, so search engines understand
 * the page (the app itself is in an iframe they don't credit to the page).
 */
function topoforge_schema() {
	$data = array(
		'@context'            => 'https://schema.org',
		'@type'               => 'WebApplication',
		'name'                => 'TopoForge',
		'url'                 => get_permalink() ? get_permalink() : home_url('/'),
		'description'         => __('Free browser tool that turns any place on Earth into a detailed, multicolour 3D-printable map model with real terrain, buildings, roads, water, parks and trees.', 'topoforge'),
		'applicationCategory' => 'DesignApplication',
		'operatingSystem'     => 'Any (web browser)',
		'isAccessibleForFree' => true,
		'offers'              => array('@type' => 'Offer', 'price' => '0', 'priceCurrency' => 'USD'),
	);
	// "/" is escaped by default and JSON_HEX_TAG escapes < and >, so the JSON can't close the script tag
	return '<script type="application/ld+json">' . wp_json_encode($data, JSON_UNESCAPED_UNICODE | JSON_HEX_TAG) . '</script>';
}

/** "west,south,east,north" with four valid, ordered coordinates, or ''. */
function topoforge_clean_area($value) {
	$parts = array_map('trim', explode(',', (string) $value));
	if (count($parts) !== 4) {
		return '';
	}
	foreach ($parts as $p) {
		if (!is_numeric($p)) {
			return '';
		}
	}
	list($w, $s, $e, $n) = array_map('floatval', $parts);
	if ($w < -180 || $e > 180 || $s < -85 || $n > 85 || $w >= $e || $s >= $n) {
		return '';
	}
	return implode(',', array_map(function ($v) {
		return rtrim(rtrim(sprintf('%.6F', $v), '0'), '.');
	}, array($w, $s, $e, $n)));
}

/** "Settings" style link on the Plugins screen pointing to the usage notes. */
function topoforge_action_links($links) {
	$links[] = '<a href="https://github.com/kromano1/map2model#wordpress" target="_blank" rel="noopener">' . esc_html__('How to use', 'topoforge') . '</a>';
	return $links;
}
add_filter('plugin_action_links_' . plugin_basename(__FILE__), 'topoforge_action_links');
