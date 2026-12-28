xquery version "3.1";

declare namespace output="http://www.w3.org/2010/xslt-xquery-serialization";

import module namespace roaster="http://e-editiones.org/roaster";
import module namespace network="http://teipublisher.com/api/network" at "network-operations.xqm";

(:~
 : Main query for all operations which let the server connect to other servers, e.g. to an
 : IIIF image server. Since eXist-db 6.4.2, only members of dba or of the network-access-group
 : (system-network by default) may do so. This query therefore runs with the rights of that
 : group (setgid, set in post-install.xql), so its users need not be members themselves.
 : system-network owns no resources except the cache for IIIF image sizes, so the group adds
 : little else than network access.
 :
 : Only the operations listed under "network" in config.json are available here, all others
 : are handled by api.xql. Operations which connect to an address given in the request, or
 : cause work on another server, should be restricted to a group of users in their API
 : specification.
 :
 : Restriction: if an operation calls util:eval, directly or by expanding a template, eXist
 : continues with the rights of the logged-in user only. Connect to other servers before that.
 :
 : This file is the same for every app: it belongs to admin and cannot be overwritten when an
 : app is updated. Everything depending on the configuration is in network-operations.xqm.
 :)
declare option output:indent "no";

roaster:route($network:specs, network:lookup#1)
