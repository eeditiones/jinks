xquery version "3.1";

(:~
 : App generator module
 :)
module namespace generator="http://tei-publisher.com/library/generator";

declare namespace repo="http://exist-db.org/xquery/repo";
declare namespace pkg="http://expath.org/ns/pkg";

import module namespace cpy="http://tei-publisher.com/library/generator/copy" at "cpy.xql";
import module namespace inspect="http://exist-db.org/xquery/inspection";
import module namespace config="https://tei-publisher.com/generator/xquery/config" at "config.xql";
import module namespace path="http://tei-publisher.com/jinks/path" at "paths.xql";
import module namespace tmpl="http://e-editiones.org/xquery/templates";

declare variable $generator:NAMESPACE := "http://tei-publisher.com/library/generator";

declare variable $generator:ERROR_NOT_FOUND := xs:QName("generator:not-found");

(:~ Jinks version - read from expath-pkg.xml :)
declare variable $generator:JINKS_VERSION := 
    let $pkgPath := $config:app-root || "/expath-pkg.xml"
    return
        if (doc-available($pkgPath)) then
            doc($pkgPath)/pkg:package/@version/string()
        else
            "unknown";

declare variable $generator:PROFILES_ROOT := $config:app-root || "/profiles";

declare function generator:profile-path($name as xs:string) {
    let $internalPath := $generator:PROFILES_ROOT || "/" || $name
    let $packaged := generator:packaged-profile-paths($name)
    return
        if (xmldb:collection-available($internalPath)) then
            $internalPath
        else if (exists($packaged)) then
            head($packaged)
        else
            for $collection in xmldb:get-child-collections(repo:get-root())
            where $collection = $name
            return
                repo:get-root() || "/" || $collection
};

(:~
 : Profiles shipped in another installed package, at <app>/profiles/<name>/config.json.
 : A config.json without a type property is ignored. The Jinks app itself is skipped;
 : its profiles are resolved through $generator:PROFILES_ROOT.
 :)
declare function generator:packaged-profile-paths($name as xs:string) as xs:string* {
    for $app in xmldb:get-child-collections(repo:get-root())
    let $profilesRoot := repo:get-root() || "/" || $app || "/profiles"
    where $profilesRoot != $generator:PROFILES_ROOT
    where xmldb:collection-available($profilesRoot || "/" || $name)
    let $path := $profilesRoot || "/" || $name
    let $configPath := $path || "/config.json"
    where util:binary-doc-available($configPath)
    let $config := generator:load-json-safe($configPath)
    where not($config?_jsonError) and map:contains($config, "type")
    return
        $path
};

(:~
 : Generate or update an application using the provided configuration and settings.
 :
 : In the settings, property "overwrite" controls how files in an existing app are updated:
 : 
 : * "overwrite=quick": check last modified date of source and if newer, check if content has changed
 : * "overwrite=all": ignore last modified date, enforce content check
 : * "overwrite=reinstall": the entire app is regenerated and then reinstalled
 :   unless local modifications were applied by the user
 :
 : @param $settings general settings to control the generator
 : @param $config user-supplied configuration, which will overwrite the config.json in the profile
 :)
declare function generator:process($settings as map(*)?, $config as map(*)?) {
    (: Added dependencies also need to be recorded in the config.json of the app :)
    let $config := generator:add-dependencies($config)
    let $context := generator:prepare($settings, $config)
    let $versionCheck :=
        if ($context?_update) then
            let $target := path:get-package-target($context?id)
            (: Try .jinks-versions.json first, fall back to config.json for backwards compatibility :)
            let $versionsPath := $target || "/.jinks-versions.json"
            let $configPath := $target || "/config.json"
            let $installedVersions :=
                if (util:binary-doc-available($versionsPath)) then
                    generator:load-json($versionsPath, map {})
                else
                    generator:load-json($configPath, map {})
            return generator:check-profile-versions($installedVersions, $context)
        else
            map { "has-breaking-changes": false() }
    let $_ := util:log("INFO", ("Version check result - has-breaking-changes: " || $versionCheck?has-breaking-changes))
    let $shouldProceed :=
        (: Only proceed with update if:
         1. Not an update (new app), OR
         2. Confirm parameter is true, OR
         3. No breaking changes detected
         :)
        not($context?_update) or
        $settings?confirm or
        not($versionCheck?has-breaking-changes)
    let $result :=
        if ($shouldProceed) then
            for $profileName in $context?profiles?*
            let $adjContext := map:merge((
                $context,
                map {
                    "source": generator:profile-path($profileName),
                    "_noDeploy": map:contains($config, "profiles") or $settings?dry,
                    "_lastModified": $settings?last-modified
                }
            ), map { "duplicates": "use-last" })
            return
                generator:write($adjContext, generator:profile-path($profileName), $config)
        else
            ()
    let $postProcessed :=
        if ($shouldProceed) then
            for $profileName in $context?profiles?*
            return
                generator:after-write($context, $result, generator:profile-path($profileName))
        else
            ()
    let $nextStep :=
        if (not($shouldProceed)) then
            map {
                "message": "Update blocked due to breaking changes. Set confirm=true to proceed.",
                "action": "CONFIRM"
            }
        else if (not(repo:list() = $context?id)) then
            map {
                "message": "Package is not deployed yet. Deploy it by calling /api/generator/{profile}/deploy" ,
                "action": "DEPLOY"
            }
        else
            map {
                "message": "Package is already deployed. No action needed",
                "action": "NONE"
            }
    return
        map {
            "messages": array { generator:filter-conflicts($result), $postProcessed },
            "config": $context,
            "version-check": $versionCheck,
            "nextStep": $nextStep
        }
};

(:~
 : Clean up the list of conflicts: if a file is copied from different profiles, keep only the last conflict message.
 :)
declare %private function generator:filter-conflicts($messages as map(*)*) {
    if (empty($messages)) then
        ()
    else
        let $next := head($messages)
        let $tail := tail($messages)
        let $laterMessages := filter($tail, function($msg) { 
            $msg?type = "conflict" and $msg?path = $next?path
        })
        return
            if (exists($laterMessages)) then
                generator:filter-conflicts($tail)
            else (
                $next,
                generator:filter-conflicts($tail)
            )
};

(:~
 : Prepare the configuration by merging all profile configurations, then for each profile, 
 : call the function annotated with "prepare" in the setup.xql, merging in any changes or additions
 : returned by that function.
 :
 : @param $settings general settings to control the generator
 : @param $config user-supplied configuration, which will overwrite the config.json in the profile
 :)
declare function generator:prepare($settings as map(*), $config as map(*)) {
    let $baseConfig := generator:config($settings, $config)
    let $mergedConfig :=
        fold-right($baseConfig?profiles?*, $baseConfig, function($profile, $config) {
            generator:call-prepare(generator:profile-path($profile), $config)
        })
    return
        $mergedConfig
};

declare %private function generator:call-prepare($collection as xs:string, $baseConfig as map(*)?) {
    let $prepFunc := generator:find-callback($collection, "prepare")
    return
        if (exists($prepFunc)) then
            map:merge(($baseConfig, ($prepFunc?2)($baseConfig)), map { "duplicates": "use-last" })
        else
            $baseConfig
};

(:
 : Write the updated app to the DB.
 : If the app is not yet deployed, or the app needs to be redeployed the dep:deploy function needs to be called afterwards
 :)
declare %private function generator:write($context as map(*)?, $collection as xs:string, $appConfig as map(*)) {
    let $writeFunc := generator:find-callback($collection, "write")
    return
        if (exists($writeFunc)) then (
            ($writeFunc?2)($context),
            generator:save-config($context, $appConfig)
        ) else (
            cpy:copy-collection($context),
            generator:save-config($context, $appConfig)
        )
};

declare function generator:after-write($context as map(*), $result as map(*)*, $collection as xs:string) {
    let $func := generator:find-callback($collection, "after-write")
    return
        if (exists($func)) then
            let $targetCollection := if ($context?_update) then path:get-package-target($context?id) else $context?target
            let $adjContext := map:merge((
                $context,
                map {
                    "base-uri": "http://localhost:" || request:get-server-port() ||
                        request:get-context-path() || "/apps/" ||
                        substring-after($targetCollection, repo:get-root()),
                    "target": $targetCollection
                }
            ), map { "duplicates": "use-last" })
            return
                ($func?2)($adjContext, $targetCollection)
        else
            ()
};

declare %private function generator:find-callback($collection as xs:string, $type as xs:string) {
    let $funcs :=
        if (util:binary-doc-available($collection || "/setup.xql")) then
            inspect:module-functions(xs:anyURI($collection || "/setup.xql"))
        else
            ()
    return
        if (exists($funcs)) then
            fold-right($funcs, (), function($func, $in) {
                if (exists($in)) then
                    $in
                else
                    let $desc := inspect:inspect-function($func)
                    let $anno := 
                        $desc/annotation[@namespace = $generator:NAMESPACE]
                            [replace($desc/annotation/@name, "^.*?:(.*)$", "$1") = $type]
                    return
                        if ($anno) then
                            [$anno, $func]
                        else
                            ()
            })
        else
            ()
};

declare function generator:find-setup($collection as xs:string) {
    if (util:binary-doc-available($collection || "/setup.xql")) then
        inspect:module-functions(xs:anyURI($collection || "/setup.xql"))
    else
        ()
};

(:~
 : Returns the merged configuration for the given profile.
 :)
declare function generator:profile($name as xs:string) as map(*) {
    let $collection := $config:app-root || "/profiles/" || $name
    return
        generator:load-json($collection || "/config.json", map {})
        => generator:extends()
};

(:~
 : Assemble the configuration by merging the config.json of the source profile and the one stored in an already installed
 : application. $userConfig will overwrite the other two.
 :)
declare %private function generator:config($settings as map(*)?, $userConfig as map(*)?) {
    let $config := generator:extends($userConfig)
    let $installedPkg := 
        if ($config?id) then
            path:get-package-target(head(($userConfig?id, $config?id)))
        else
            ()
    let $tempTarget :=  $config:temp_directory || "/" || $config?pkg?abbrev
    let $config :=
        map:merge((
            $config,
            map {
                "target":
                    if ($settings?overwrite = $cpy:OVERWRITE_REINSTALL) then
                        $tempTarget
                    else
                        head(($installedPkg, $tempTarget)),
                "_update": exists($installedPkg) and $settings?overwrite != $cpy:OVERWRITE_REINSTALL,
                "_overwrite": $settings?overwrite,
                "_dry": $settings?dry,
                "template-suffix": "\.tpl"
            })
        , map { "duplicates": "use-last" })
    return
        map:merge(($config, map { 
            "skip": array { distinct-values(($config?skip?*, "setup.xql", if ($config?type = "bootstrap") then () else "config.json")) }
        }), map { "duplicates": "use-last" })
};

(:~
 : Merge the configurations of all inherited profiles. List of inherited profiles
 : is written to property "profiles".
 :)
declare function generator:extends($config as map(*)) {
    generator:extends(generator:add-dependencies($config), ())
};

(:~
 : Complete the list of profiles an app is built from: if one of them depends on another feature or
 : theme which is not in the list, it is inserted directly before the profile which needs it.
 : This matters for apps created with an older version of Jinks, because a profile may have
 : acquired new dependencies since then.
 :)
declare %private function generator:add-dependencies($config as map(*)) as map(*) {
    if (exists($config?extends)) then
        let $listed := generator:extended-profiles($config)
        let $included := $listed ! generator:included-profiles(., ())
        let $completed :=
            fold-left($listed, (), function($result, $name) {
                $result,
                generator:missing-dependencies($name, ($included, $result)),
                $name
            })
        return
            map:put($config, "extends", array { $completed })
    else
        $config
};

(:~
 : Find the features and themes the given profile needs, directly or indirectly, but which are not
 : among the known ones. Each is preceded by its own dependencies.
 :
 : The dependencies of a blueprint are only suggestions, which users may have deselected on purpose,
 : so they are not enforced. The base profile is likewise left for the user to choose.
 :)
declare %private function generator:missing-dependencies($name as xs:string, $known as xs:string*) as xs:string* {
    let $dependencies :=
        for $included in generator:included-profiles($name, ())
        let $config := generator:profile-config($included)
        where not($config?type = "blueprint")
        return
            $config?depends?*
    return
        fold-left(distinct-values($dependencies), (), function($missing, $dependency) {
            $missing,
            if ($dependency = ($known, $missing)
                or not(generator:profile-config($dependency)?type = ("feature", "theme"))) then
                ()
            else (
                generator:missing-dependencies($dependency, ($known, $missing, $dependency)),
                $dependency
            )
        })
};

(:~
 : Returns the name of the given profile and of all profiles it extends.
 :)
declare %private function generator:included-profiles($name as xs:string, $visited as xs:string*) as xs:string* {
    if ($name = $visited) then
        ()
    else (
        $name,
        generator:extended-profiles(generator:profile-config($name))
            ! generator:included-profiles(., ($visited, $name))
    )
};

(:~
 : The profiles listed in "extends", which may be an array or a single name.
 :)
declare %private function generator:extended-profiles($config as map(*)) as xs:string* {
    if ($config?extends instance of array(*)) then
        $config?extends?*
    else
        $config?extends
};

declare %private function generator:profile-config($name as xs:string) as map(*) {
    generator:load-json(generator:profile-path($name) || "/config.json", map {})
};

declare %private function generator:extends($config as map(*), $profile as xs:string?) {
    if (exists($config?extends)) then
        let $extendedProfiles := generator:extended-profiles($config)
        let $extendedConfig :=
            for $extProfile in $extendedProfiles
            where not($extProfile = $profile)
            let $profileConfig := generator:profile-config($extProfile)
            let $profileVersion := ($profileConfig?version, "1.0.0")[1]
            let $profileChanges := $profileConfig?changes
            let $extendedProfileConfig :=
                $profileConfig
                => generator:extends($extProfile)
            let $recursiveVersions := $extendedProfileConfig?profile-versions
            let $recursiveChanges := $extendedProfileConfig?profile-changes
            return
                map:merge((
                    $extendedProfileConfig,
                    map {
                        "profile-versions": map:merge((
                            $recursiveVersions,
                            map { $extProfile: $profileVersion }
                        ), map { "duplicates": "use-last" }),
                        "profile-changes": map:merge((
                            $recursiveChanges,
                            if (exists($profileChanges)) then
                                map { $extProfile: $profileChanges }
                            else
                                ()
                        ), map { "duplicates": "use-last" })
                    }
                ), map { "duplicates": "use-last" })
        return
            tmpl:merge-deep((
                $extendedConfig,
                map {
                    "profiles": array { $extendedConfig?profiles?*, $profile }
                },
                map:remove(map:remove(map:remove($config, "extends"), "profile-versions"), "profile-changes")
            ))
    else
        map:merge((
            $config,
            map {
                "profiles": array { $config?profiles?*, $profile }
            }
        ), map { "duplicates": "use-last" })
};

(:~
 : Compare current profile versions with installed versions and detect potential breaking changes.
 : Returns a map with profile names that have major version bumps.
 :)
declare function generator:check-profile-versions($installedConfig as map(*), $newConfig as map(*)) as map(*) {
    let $installedVersions :=
        if (exists($installedConfig?profiles)) then
            (: New format from .jinks-versions.json :)
            $installedConfig?profiles
        else if (exists($installedConfig?profile-versions)) then
            (: Old format from config.json (backwards compatibility) :)
            $installedConfig?profile-versions
        else
            (: Backwards compatibility: assume 1.0.0 for profiles array :)
            map:merge(
                for $profile in $installedConfig?profiles?*
                return
                    map { $profile: "1.0.0" }
            )
    let $newVersions := $newConfig?profile-versions
    let $newChanges := $newConfig?profile-changes
    let $breaking :=
        map:merge(
            map:for-each($newVersions, function($profile, $newVersion) {
                let $installedVersion := $installedVersions($profile)
                let $newMajor := xs:integer(tokenize($newVersion, '\.')[1])
                let $installedMajor := if (exists($installedVersion)) then xs:integer(tokenize($installedVersion, '\.')[1]) else 0
                let $profileChanges := $newChanges($profile)
                let $versionChange := if (exists($profileChanges)) then $profileChanges($newVersion) else ()
                return
                    if (exists($installedVersion) and $newMajor > $installedMajor) then
                        map:entry($profile, map {
                            "installed": $installedVersion,
                            "new": $newVersion,
                            "changes": $versionChange
                        })
                    else
                        ()
            })
        )
    let $_ := util:log("INFO", ("Breaking changes detected: " || (not(empty(map:keys($breaking))))))
    return
        map {
            "has-breaking-changes": not(empty(map:keys($breaking))),
            "breaking-profiles": $breaking
        }
};

declare function generator:load-json($path as xs:string, $default as map(*)?) {
    if (util:binary-doc-available($path)) then
        json-doc($path)
    else
        $default
};

(:~
 : Like load-json, but never throws: invalid JSON yields a map with _jsonError.
 : Missing file yields map {} (same as load-json with default map {}).
 :)
declare function generator:load-json-safe($path as xs:string) as map(*) {
    if (util:binary-doc-available($path)) then
        try {
            let $parsed := json-doc($path)
            return
                if ($parsed instance of map(*)) then
                    $parsed
                else
                    map {
                        "_jsonError": true(),
                        "_path": $path,
                        "_message": "config.json must be a JSON object",
                        "_code": "jinks:not-object"
                    }
        } catch * {
            map {
                "_jsonError": true(),
                "_path": $path,
                "_message": string($err:description),
                "_code": string($err:code)
            }
        }
    else
        map {}
};

declare %private function generator:save-config($context as map(*), $appConfig as map(*)) {
    if ($context?_dry or $context?type = "bootstrap") then
        ()
    else
        let $storeConfig := map:merge((
            (: map:entry("profiles", $context?profiles), :)
            $appConfig
        ), map { "duplicates": "use-last" })
        let $versionsConfig := map:merge((
            map { "jinks": $generator:JINKS_VERSION },
            if (exists($context?profile-versions)) then
                map { "profiles": $context?profile-versions }
            else
                ()
        ), map { "duplicates": "use-last" })
        return (
            xmldb:store($context?target, "config.json", serialize($storeConfig, map { "method": "json", "indent": true()}))[2],
            xmldb:store($context?target, ".jinks-versions.json", serialize($versionsConfig, map { "method": "json", "indent": true()}))[2],
            xmldb:store($context?target, "context.json", serialize($context, map { "method": "json", "indent": true()}))[2]
        )
};

declare function generator:get-package-descriptor($uri as xs:string?) {
    if (not(repo:list()[. = $uri])) then
        ()
    else
        repo:get-resource($uri, "expath-pkg.xml")
        => util:binary-to-string()
        => parse-xml()
};

declare %private function generator:load-template-map($collection as xs:string?) {
    if ($collection and util:binary-doc-available($collection || "/.jinks.json")) then
        json-doc($collection || "/.jinks.json")
    else
        map {}
};