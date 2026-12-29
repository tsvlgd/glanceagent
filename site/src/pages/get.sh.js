// Serves scripts/get.sh as <site>/get.sh, copied when the site is built.
import script from '../../../scripts/get.sh?raw';

export const GET = () => new Response(script, {headers: {'Content-Type': 'text/x-shellscript; charset=utf-8'}});
