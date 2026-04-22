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
                $entry = self::enrichReactionEvent($entry, $params);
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
                $entry = self::enrichThreadContext($entry, $threadID);
            }
        } catch (\Exception $e) {
            // Don't let enrichment failures break event logging
        }

        return $entry;
    }

    private static function enrichReactionEvent(array $entry, array $params) {
        // Only enrich forum post reactions; other reactables (comments, gallery
        // images, …) aren't useful context in this pipeline.
        $data = isset($params['data']) && is_array($params['data']) ? $params['data'] : [];
        $objectType = isset($data['objectType']) ? $data['objectType']
            : (isset($params['objectType']) ? $params['objectType'] : null);
        if ($objectType !== 'com.woltlab.wbb.likeablePost') {
            return $entry;
        }
        $postID = isset($data['objectID']) ? $data['objectID']
            : (isset($params['objectID']) ? $params['objectID'] : null);
        if (!$postID) {
            return $entry;
        }
        try {
            $post = new Post($postID);
            if (!$post->postID) {
                return $entry;
            }
            $entry['post'] = [
                'id'      => $post->postID,
                'subject' => $post->subject ?: null,
            ];
            $entry = self::enrichThreadContext($entry, $post->threadID);
        } catch (\Exception $e) {
            // Don't let enrichment failures break event logging
        }
        return $entry;
    }

    /**
     * Populate $entry['thread'] and $entry['board'] (root-to-leaf array) for
     * the given thread id.
     */
    private static function enrichThreadContext(array $entry, $threadID) {
        $thread = new Thread($threadID);
        if (!$thread->threadID) {
            return $entry;
        }
        $entry['thread'] = [
            'id'    => $thread->threadID,
            'title' => $thread->topic,
        ];
        $boardPath = self::buildBoardPath($thread->boardID);
        if (!empty($boardPath)) {
            $entry['board'] = $boardPath;
        }
        return $entry;
    }

    /**
     * Walk the board hierarchy from the given leaf id up to the root. Returns
     * a root-to-leaf array of {id, title}; titles are resolved via
     * Board::getTitle() since $board->title is a language phrase key.
     */
    private static function buildBoardPath($boardID) {
        $path = [];
        $seen = [];
        $current = new Board($boardID);
        while ($current && $current->boardID && !isset($seen[$current->boardID])) {
            $seen[$current->boardID] = true;
            $path[] = [
                'id'    => $current->boardID,
                'title' => $current->getTitle(),
            ];
            if (!$current->parentID) break;
            $current = new Board($current->parentID);
        }
        return array_reverse($path);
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
