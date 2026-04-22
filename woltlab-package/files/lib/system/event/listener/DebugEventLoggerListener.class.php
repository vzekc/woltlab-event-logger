<?php
namespace wcf\system\event\listener;

use wcf\data\AbstractDatabaseObjectAction;
use wcf\system\WCF;
use wbb\data\post\Post;
use wbb\data\thread\Thread;
use wbb\data\board\Board;

class DebugEventLoggerListener implements IParameterizedEventListener {

    /** Actions to suppress entirely. */
    private static $ignoredActions = [
        'poll',
        'keepAlive',
        'getConversations',
        'quickReply',            // conversation quick reply
    ];

    /** Class name fragments that indicate conversation-related events. */
    private static $ignoredClassFragments = [
        'conversation',
        'email',
    ];

    public function execute($eventObj, $className, $eventName, array &$parameters) {
        // Drop conversation-related classes
        if (self::isIgnoredClass($className)) {
            return;
        }

        $entry = self::baseEntry($className, $eventName);

        if ($eventObj instanceof AbstractDatabaseObjectAction) {
            $actionName = $eventObj->getActionName();

            if (in_array($actionName, self::$ignoredActions, true)) {
                return;
            }

            $entry['action'] = $actionName;
            $entry['objectType'] = self::extractObjectType($className);
            $entry['objectIDs'] = $eventObj->getObjectIDs();

            if ($actionName === 'create') {
                $params = $eventObj->getParameters();
                if (isset($params['data'])) {
                    $entry['data'] = self::sanitize($params['data']);
                }
                $returnValues = $eventObj->getReturnValues();
                if (isset($returnValues['returnValues'])) {
                    $obj = $returnValues['returnValues'];
                    if (is_object($obj) && method_exists($obj, 'getObjectID')) {
                        $entry['newObjectID'] = $obj->getObjectID();
                    }
                }
            }

            // Enrich post events with thread/board context
            if ($entry['objectType'] === 'post') {
                $entry = self::enrichPostEvent($entry, $eventObj);
            }

            if ($actionName === 'react') {
                $params = $eventObj->getParameters();
                if (isset($params['data'])) {
                    $entry['data'] = $params['data'];
                }
                foreach (['objectID', 'objectType', 'reactionTypeID'] as $key) {
                    if (isset($params[$key])) {
                        $entry[$key] = $params[$key];
                    }
                }
            }
        }

        self::write($entry);
    }

    private static function enrichPostEvent(array $entry, $eventObj) {
        try {
            // For create actions, the post data is in the parameters
            $params = $eventObj->getParameters();
            $threadID = isset($params['data']['threadID']) ? $params['data']['threadID'] : null;
            $postID = null;

            // For triggerPublication and others, look up via objectIDs
            if (!$threadID && !empty($entry['objectIDs'])) {
                $postID = $entry['objectIDs'][0];
                $post = new Post($postID);
                if ($post->postID) {
                    $threadID = $post->threadID;
                    $entry['post'] = [
                        'subject' => $post->subject ?: null,
                    ];
                }
            }

            if ($threadID) {
                $thread = new Thread($threadID);
                if ($thread->threadID) {
                    $entry['thread'] = [
                        'id'    => $thread->threadID,
                        'title' => $thread->topic,
                    ];

                    // Walk the board hierarchy from leaf to root, then reverse so the
                    // resulting array goes root -> leaf. Each $board->title is a
                    // language phrase key; getTitle() resolves it.
                    $boardPath = [];
                    $current = new Board($thread->boardID);
                    $seen = [];
                    while ($current && $current->boardID && !isset($seen[$current->boardID])) {
                        $seen[$current->boardID] = true;
                        $boardPath[] = [
                            'id'    => $current->boardID,
                            'title' => $current->getTitle(),
                        ];
                        if (!$current->parentID) break;
                        $current = new Board($current->parentID);
                    }
                    if (!empty($boardPath)) {
                        $entry['board'] = array_reverse($boardPath);
                    }
                }
            }
        } catch (\Exception $e) {
            // Don't let enrichment failures break event logging
        }

        return $entry;
    }

    private static function isIgnoredClass($className) {
        $lower = strtolower($className);
        foreach (self::$ignoredClassFragments as $fragment) {
            if (strpos($lower, $fragment) !== false) {
                return true;
            }
        }
        return false;
    }

    private static function baseEntry($className, $eventName) {
        $entry = [
            'time'  => date('c'),
            'class' => $className,
            'event' => $eventName,
        ];
        $user = WCF::getUser();
        if ($user && $user->userID) {
            $entry['user'] = [
                'id'   => $user->userID,
                'name' => $user->username,
            ];
        }
        return $entry;
    }

    private static function extractObjectType($className) {
        if (preg_match('/\\\\data\\\\(.+?)\\\\/', $className, $m)) {
            return $m[1];
        }
        return $className;
    }

    private static function sanitize(array $data) {
        $out = [];
        foreach ($data as $key => $value) {
            if (is_string($value) && strlen($value) > 200) {
                $out[$key] = mb_substr($value, 0, 200) . '…';
            } elseif (is_array($value)) {
                $out[$key] = '[array]';
            } else {
                $out[$key] = $value;
            }
        }
        return $out;
    }

    private static function write(array $entry) {
        $line = json_encode($entry, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n";
        file_put_contents(WCF_DIR . 'log/events.log', $line, FILE_APPEND | LOCK_EX);
    }
}
